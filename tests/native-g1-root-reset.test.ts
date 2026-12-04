import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
const read=(file:string)=>readFileSync(new URL('./fixtures/native-g1-root-reset/'+file,import.meta.url));
const lift=(kind:string)=>{
  const r=decompile(read(kind+'.luauc'));
  if(!r.ok)throw new Error(r.error);
  return r;
};
it('recognizes proven physical root resets without inventing local ranges for a spanning binding',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [sum,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(sum);
  }
  expect(lift('reset').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(3);
  expect(lift('spanning').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(0);
  expect(lift('reset.O2g1').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(3);
  expect(lift('spanning.O2g1').ast.body.statements.filter(s=>s.kind==='do')).toHaveLength(0);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('retains effects, nil slots, and escaping lexical functions in independent root regions',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-g1-root-reset-'));
  try{
    const filename=join(dir,'probe.luau');
    const run=(s:string,opt:string)=>{
      writeFileSync(filename,`
local env=setmetatable({}, {__index=getfenv()})
local handlers={}
local trace={}
env.make=function(i)
    table.insert(trace,i)
    if i % 100 == 3 then return nil end
    return i
end
env.emit=function(phase, ...)
    local p=table.pack(...)
    handlers[phase]=p[p.n]
    print(phase,p.n,p[1],p[3])
end
local f=assert(loadstring(${JSON.stringify(s)}))
setfenv(f,env)()
for i=1,4 do print(handlers[i](function(n) return n+i end,i*10)) end
print(table.concat(trace,","))
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,[opt,filename],{encoding:'utf8',timeout:10000});
    };
    for(const profile of ['','.O2g1'])for(const mode of ['reset','spanning']){
      const opt=profile?'-O2':'-O0';
      const expected=run(read(mode+'.luau').toString(),opt);
      expect(expected).toContain('11\tnil\t10\n22\tnil\t20\n33\tnil\t30\n44\tnil\t40\n');
      expect(run(lift(mode+profile).source,opt)).toBe(expected);
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
