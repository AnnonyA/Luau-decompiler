import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const file=(name:string)=>readFileSync(new URL(`./fixtures/inline-numeric-selection/${name}`,import.meta.url));
it('keeps pinned O2 bytecode for a helper after a numeric selection',()=>{
  for(const line of file('sha256.txt').toString().trim().split('\n')){
    const [hash,name]=line.split('  ');
    expect(createHash('sha256').update(file(name!)).digest('hex')).toBe(hash);
  }
});
it.each([1,2])('restores a numeric helper without extra predicate calls at O2g%i',(g)=>{
  const bytes=file(`O2g${g}.luauc`);
  const rebuilt=decompile(bytes,{opcodeEncoding:'official'});
  const disabled=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!rebuilt.ok||!disabled.ok)throw Error('decompilation failed');
  expect(rebuilt.validation).toEqual([]);
  expect(rebuilt.source).toMatch(/weighted\(if /);
  expect(disabled.source).not.toMatch(/weighted\(if /);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-numeric-selection-'));
  try{
    const run=(src:Buffer|string)=>{
      const p=join(dir,'test.luau');
      writeFileSync(p,src);
      return execFileSync(vm,['-O2',`-g${g}`,p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(file('original.luau'));
    expect(expected).toBe('16\t25\t2\n');
    expect(run(rebuilt.source)).toBe(expected);
    expect(run(disabled.source)).toBe(expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
