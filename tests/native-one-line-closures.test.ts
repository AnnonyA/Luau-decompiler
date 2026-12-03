import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const input=(name:string)=>readFileSync(new URL(`./fixtures/native-line-closures/native-line-${name}.luauc`,import.meta.url));
it('only compacts expressions and their calls when the original line is supported',()=>{
 const mono=decompile(input('closures')), multi=decompile(input('multiline'));
 if(!mono.ok||!multi.ok)throw new Error('fixture decode');
 expect(mono.source).toMatch(/function\(\) local obj = nil; return obj\.field end; local ok1, e1 = pcall/);
 expect(mono.source).toMatch(/function\(\) error\("marker"\) end; local onError = function/);
 expect(multi.source).toMatch(/function\(\)\n +local obj = nil\n +return obj\.field/);
 expect(multi.source).not.toContain('local obj = nil; return');
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves the relative locations of independent caught errors',()=>{
 const r=decompile(input('closures'));
 if(!r.ok)throw new Error(r.error);
 const dir=mkdtempSync(join(tmpdir(),'luvex-line-closures-'));
 try{
  const f=join(dir,'probe.luau');
  writeFileSync(f,r.source);
  const out=execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O1',f],{encoding:'utf8',timeout:6000});
  const lines=[...out.matchAll(/probe\.luau:(\d+):/g)].map(x=>Number(x[1]));
  expect(lines).toHaveLength(3);
  expect(lines.slice(1).map((line,i)=>line-lines[i]!)).toEqual([1,1]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps spacing between multiline error bodies passed as one native call expression',()=>{
 const r=decompile(input('multiline'));
 if(!r.ok)throw new Error(r.error);
 expect(r.source).toMatch(/return obj\.field\nend; local ok1, e1 = pcall/);
 const dir=mkdtempSync(join(tmpdir(),'luvex-line-multiline-'));
 try {
   const f=join(dir,'probe.luau');
   writeFileSync(f,r.source);
   const out=execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O1',f],{encoding:'utf8',timeout:6000});
   const lines=[...out.matchAll(/probe\.luau:(\d+):/g)].map(x=>Number(x[1]));
   expect(lines).toHaveLength(2);
   expect(lines[1]!-lines[0]!).toBe(3);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
