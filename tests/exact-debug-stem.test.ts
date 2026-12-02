import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {chunk,ident,lit,type Statement} from '../src/ast/Ast.js';
import {restoreDebugShadowNames} from '../src/reconstruct/DebugShadowNames.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/exact-debug-stem/'+f,import.meta.url));
const opts={opcodeEncoding:'official'} as const;

it('pins native start-bound inputs',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g1','O0g2','O1g2','O2g2'])('restores the raw local name without altering loop paths at %s',profile=>{
  const r=decompile(read(profile+'.luauc'),opts);
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile.endsWith('g2')){
    expect(r.source).toMatch(/local start(?:: number)? = 1/);
    expect(r.source).toContain('for index = start');
  }else expect(r.source).not.toContain('local start');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const folder=mkdtempSync(join(tmpdir(),'luvex-exact-local-'));
  try {
    const run=(body:string)=>{
      const file=join(folder,'witness.luau');
      writeFileSync(file,`local function load()
${body}
end
local reduce=load()
local function callback(sum,value,index) print(sum,value,index); return sum+value end
for _,spec in {{3,4,5},{}} do
    local fromNil=table.pack(reduce(spec,callback,nil))
    local fromZero=table.pack(reduce(spec,callback,0))
    print(fromNil.n,fromNil[1],fromNil[2],fromZero.n,fromZero[1],fromZero[2])
end`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(read('original.luau').toString());
    expect(expected).toContain('2\t12\tnil\t2\t12\tnil');
    expect(expected).toContain('2\tnil\tnil\t2\t0\tnil');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(folder,{recursive:true,force:true});}
});

it('refuses a later reused slot, a wrong physical writer, and a conflicting global',()=>{
  const m=decodeOnly(read('O0g2.luauc'),opts).module;
  const p=m.prototypes[0]!;
  const l=p.locals.find(v=>v.name==='start')!;
  const writer=p.instructions.find(i=>i.defs.includes(l.register)&&i.pc+i.width===l.startPc)!;
  const test=(pc:number, global:boolean, later:boolean)=>{
    const definition={prototypeId:p.id,pc,register:l.register,debugName:'start'};
    const decl:Statement={kind:'local',names:['working'],values:[lit(1)],definition};
    const ast=chunk([decl,{kind:'return',values:global?[ident('start'),ident('working')]:[ident('working')]}]);
    const module=later?{...m,prototypes:m.prototypes.map(q=>q.id===p.id?
      {...q,locals:q.locals.map(x=>x===l?{...x,startPc:x.startPc+1}:x)}:q)}:m;
    restoreDebugShadowNames(ast,module,module);
    return decl.names[0];
  };
  expect(test(writer.pc,false,false)).toBe('start');
  expect(test(writer.pc,false,true)).toBe('working');
  expect(test(0,false,false)).toBe('working');
  expect(test(writer.pc,true,false)).toBe('working');
});
