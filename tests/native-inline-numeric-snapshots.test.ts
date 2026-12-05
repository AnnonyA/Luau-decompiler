import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-inline-numeric-snapshots/${name}`,import.meta.url));

it('pins the stock compiler bytes and independent numeric snapshot controls',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('restores numeric calls without rewriting the time of a read in %s',profile=>{
  for(const name of ['closed','observed','before-write']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')){
      if(name==='observed')expect(r.source.match(/\bbound\(/g)).toHaveLength(1);
      else{
        const line=r.source.split('\n').find(x=>x.includes('-= bound('));
        expect(line).toBeDefined();
        const m=line?.match(/(\w+)\s*-= bound\((\w+),/);
        expect(m).not.toBeNull();
        if(name==='closed')expect(m?.[1]).toBe(m?.[2]);
        else expect(m?.[1]).not.toBe(m?.[2]);
      }
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-inline-numeric-snapshot-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const run=(file:string,o:string)=>execFileSync(vm,[o,file],{encoding:'utf8',timeout:5000});
      expect(run(rebuilt,'-O0')).toBe(run(original,'-'+profile.slice(0,2)));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
