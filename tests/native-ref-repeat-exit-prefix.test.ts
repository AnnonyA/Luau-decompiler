import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const read=(file:string)=>readFileSync(new URL('./fixtures/native-ref-repeat-exit-prefix/'+file, import.meta.url));
const rebuilt=(name:string)=>{
  const result=decompile(read(name+'.luauc'));
  if(!result.ok)throw new Error(result.error);
  return result.source;
};

it('updates the final open cell on its private successful edge before leaving the repeat',()=>{
  for(const row of read('sha256.txt').toString().trim().split('\n')){
    const [hash,file]=row.split('  ');
    expect(createHash('sha256').update(read(file!)).digest('hex')).toBe(hash);
  }
  expect(rebuilt('isolated-prefix')).toMatch(/\b(\w+) \+= 1000\s+break\b/);
  expect(rebuilt('immediate-infinite-prefix')).toMatch(/\b(\w+) \+= \(1\/0\)\s+break\b/);
  expect(rebuilt('dead-high-scratch-prefix')).toMatch(/\b(\w+) \+= \(1\/0\)\s+break\b/);
  expect(rebuilt('observed-prefix')).toContain('"finish"');
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('retains earlier cells and does not absorb an exit with observable intervening work',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-native-ref-repeat-exit-prefix-'));
  try {
    const path=join(dir,'rebuilt.luau');
    for(const name of ['isolated-prefix','immediate-infinite-prefix','dead-high-scratch-prefix','observed-prefix']){
      writeFileSync(path,rebuilt(name));
      const out=execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O2',path],{timeout:10000});
      // Rosetta indexes distinct native table identities rather than raw
      // addresses, which change across Luau processes.
      if(name==='dead-high-scratch-prefix'){
        const indices=new Map<string,number>();
        const stable=out.toString().replace(/table: 0x[0-9a-f]+/gi,address=>{
          if(!indices.has(address))indices.set(address,indices.size+1);
          return 'table: 0x#'+indices.get(address);
        });
        expect(stable).toBe(read(name+'.stdout').toString());
      }else expect(out).toEqual(read(name+'.stdout'));
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
