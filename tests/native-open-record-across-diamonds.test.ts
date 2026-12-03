import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-open-record-across-diamonds/'+name,import.meta.url));
const rebuilt=(mode:string)=>{
 const r=decompile(read(mode+'.luauc'));
 if(!r.ok)throw new Error(r.error);
 return r.source;
};
it('preserves the keyed record through both scalar diamonds into its one open SETLIST',()=>{
 for(const row of read('sha256.txt').toString().trim().split('\n')){
  const [sum,name]=row.split('  ');
  expect(createHash('sha256').update(read(name!)).digest('hex')).toBe(sum);
 }
 const source=rebuilt('fixed');
 expect(source).toMatch(/return \{ a = false, b = nil, \[\w+\] = "chosen", \w+, tail\(\) \}/);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps both key choices, preceding effects, false, nil holes and a deliberately scalar tail',()=>{
 const dir=mkdtempSync(join(tmpdir(),'luvex-native-open-record-diamonds-'));
 try {
  const file=join(dir,'probe.luau');
  const run=(source:string)=>{
   writeFileSync(file,`
local build=assert(loadstring(${JSON.stringify(source)}))()
local function check(flag,initial)
  local events=""
  local function first() events ..= "f"; return initial end
  local function tail() events ..= "t"; return nil,7,nil,9 end
  local t=build(flag,first,tail)
  print(t.a,t.b,t.left,t.right,t[1],t[2],t[3],t[4],t[5],events)
end
check(true,false)
check(false,"set")
`);
   return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',file],{encoding:'utf8',timeout:6000});
  };
  for(const mode of ['fixed','scalar']){
   const want=run(read(mode+'.luau').toString());
   expect(want).toContain(mode==='fixed'?'fallback\tnil\t7\tnil\t9\tft':'fallback\tnil\tnil\tnil\tnil\tft');
   expect(run(rebuilt(mode))).toBe(want);
  }
 } finally {rmSync(dir,{recursive:true,force:true});}
});
