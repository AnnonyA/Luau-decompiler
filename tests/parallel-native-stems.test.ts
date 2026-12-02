import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {restoreDebugShadowNames} from '../src/reconstruct/DebugShadowNames.js';
import {chunk,ident,lit,type LocalDeclaration} from '../src/ast/Ast.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/parallel-native-stems/'+f,import.meta.url));
const opts={opcodeEncoding:'official'} as const;

it('pins the parallel lexical evidence and its authored source',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
});

it.each(['O0g1','O0g2','O1g2','O2g2'])('keeps fixed RHS ordering, capture and original slot names at %s',tag=>{
  const r=decompile(read(tag+'.luauc'),opts);
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(tag.endsWith('g2'))expect(r.source).toContain('local accumulated, cursor = initial, one()');
  else expect(r.source).not.toContain('local accumulated, cursor');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-parallel-raw-'));
  try{
    const run=(body:string)=>{
      const p=join(dir,'witness.luau');
      writeFileSync(p,`local function load()
${body}
end
local f=load()
local function one() print("one"); return 1,nil,123 end
local function prior(a,b,i) print("prior",a,b,i); return a+b end
local function observe(sample) local r=table.pack(sample()); print("capture",r.n,r[1],r[2]) end
for _,entry in {{nil},{0}} do
  local r=table.pack(f({4,5},entry[1],one,prior,observe))
  print(r.n,r[1],r[2])
end`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(read('original.luau').toString());
    expect(expected).toContain('capture\t2\t9\tnil');
    expect(expected).toContain('one\nprior\t4\t5\t2\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('does not associate a peer slot or capture a preexisting initializer binding',()=>{
  const input=read('O0g2.luauc');
  const m=decodeOnly(input,opts).module;
  const r=decompile(input,opts);
  if(!r.ok)throw Error(r.error);
  const fn=r.ast.body.statements.find(s=>s.kind==='function-decl');
  if(fn?.kind!=='function-decl')throw Error('fixture function');
  const decl=fn.body.statements.find(s=>s.kind==='local'&&s.names.length===2);
  if(decl?.kind!=='local'||!decl.slotDefinitions?.[0]||!decl.slotDefinitions?.[1])throw Error('fixture definitions');
  const make=(wrong:boolean, conflicts:boolean)=>{
    const pair:LocalDeclaration={...decl,names:['renamedValue','renamedCursor'],values:[lit(7),lit(3)],
      slotDefinitions:wrong?[decl.slotDefinitions![1],decl.slotDefinitions![0]]:decl.slotDefinitions};
    const a=chunk([pair,{kind:'return',values:conflicts?[ident('accumulated'),ident('renamedValue'),ident('renamedCursor')]:[ident('renamedValue'),ident('renamedCursor')]}]);
    restoreDebugShadowNames(a,m,m);
    return pair.names;
  };
  expect(make(false,false)).toEqual(['accumulated','cursor']);
  expect(make(true,false)).toEqual(['renamedValue','renamedCursor']);
  expect(make(false,true)).toEqual(['renamedValue','cursor']);
});
