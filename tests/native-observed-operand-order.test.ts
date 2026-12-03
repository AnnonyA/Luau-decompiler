import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const fixture=new URL('./fixtures/native-observed-operand-order/',import.meta.url);
function rebuild():string {
  const r=decompile(readFileSync(new URL('operand-order.luauc',fixture)));
  if(!r.ok) throw new Error(r.error);
  return r.source;
}
it('preserves native lookup order when a comparison swaps its operand registers',()=>{
  const code=rebuild();
  expect(code).toMatch(/return first >= second/);
  expect(code).toMatch(/return first <= second/);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('preserves values and global-read trace under an effectful environment',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-observed-operands-'));
  try {
    const source=join(dir,'source.luau'), rebuilt=join(dir,'rebuilt.luau');
    writeFileSync(source,readFileSync(new URL('operand-order.luau',fixture)));
    writeFileSync(rebuilt,rebuild());
    const run=(file:string)=>execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',file],{encoding:'utf8',timeout:6000});
    expect(run(source)).toBe('true\tfirst,second\nfalse\tfirst,second\n');
    expect(run(rebuilt)).toBe(run(source));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('does not move a fixed result guard across the outer callee lookup',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-observed-call-guard-'));
  try {
    const source=join(dir,'source.luau'), rebuilt=join(dir,'rebuilt.luau');
    const r=decompile(readFileSync(new URL('call-guard-order-g1.luauc',fixture)));
    if(!r.ok) throw new Error(r.error);
    writeFileSync(source,readFileSync(new URL('call-guard-order.luau',fixture)));
    writeFileSync(rebuilt,r.source);
    const run=(file:string)=>execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',file],{encoding:'utf8',timeout:6000});
    expect(run(source)).toBe('50\tlookup,emit\n50\temit,lookup\n');
    expect(run(rebuilt)).toBe(run(source));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps a materialized guard and by-value capture before later global reads',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-observed-guard-join-'));
  try {
    const source=join(dir,'source.luau'), rebuilt=join(dir,'rebuilt.luau');
    const r=decompile(readFileSync(new URL('guard-join-order.luauc',fixture)));
    if(!r.ok) throw new Error(r.error);
    writeFileSync(source,readFileSync(new URL('guard-join-order.luau',fixture)));
    writeFileSync(rebuilt,r.source);
    const run=(file:string)=>execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',file],{encoding:'utf8',timeout:6000});
    expect(run(source)).toBe('50\tlookup,emit\n50\temit,lookup\nthird\tfirst\tsecond\tfirst,second,third\n');
    expect(run(rebuilt)).toBe(run(source));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
