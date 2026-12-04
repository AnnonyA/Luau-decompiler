import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(name:string)=>readFileSync(new URL('./fixtures/native-early-return-captured-repeat/'+name,import.meta.url));
function source(){
 const x=decompile(read('early.luauc'));
 if(!x.ok)throw new Error(x.error);
 return x.source;
}
it('distinguishes an early return from the normal check that exits a captured repeat',()=>{
  expect(createHash('sha256').update(read('early.luauc')).digest('hex')).toBe(read('sha256.txt').toString().split('  ')[0]);
  const s=source();
  expect(s).toMatch(/if exit\(n\) then\s+return\s+end/);
  expect(s).toMatch(/r \+= 1000\s+break/);
  expect(s).toContain('return out');
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('retains distinct live iteration closures and early exits before the true repeat continuation',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-return-captured-repeat-'));
  try{
    const filename=join(dir,'probe.luau');
    const run=(s:string)=>{
      writeFileSync(filename,`
local build=assert(loadstring(${JSON.stringify(s)}))()
local log=""
local function exitAt(target)
    return function(n) log ..= tostring(n); return n==target end
end
local x=table.pack(build(exitAt(3)))
print(x.n,log)
log=""
local finish=assert(build(exitAt(7)))
print(#finish,log,finish[1](),finish[2](),finish[1](5))
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O2',filename],{encoding:'utf8',timeout:6000});
    };
    expect(run(read('early.luau').toString())).toBe('0\t13\n2\t13\t1\t1005\t6\n');
    expect(run(source())).toBe('0\t13\n2\t13\t1\t1005\t6\n');
  } finally{rmSync(dir,{recursive:true,force:true});}
});
