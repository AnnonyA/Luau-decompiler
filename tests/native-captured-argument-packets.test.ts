import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-captured-argument-packets/${name}`,import.meta.url));
it('pins stock compiler captures and effect-order controls',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('restores only the proved before and after argument lanes in %s',profile=>{
  for(const name of ['ordered','observer']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')){
      const uses=r.source.split('\n').filter(l=>l.includes('inc()')&&!l.includes('function'));
      if(name==='ordered'){
        expect(uses).toHaveLength(3);
        expect(uses[0]).toMatch(/print\((\w+), inc\(\), \1\)/);
        expect(uses[1]).toMatch(/print\(select\(2, (\w+), inc\(\), \1\)\)/);
        expect(uses[2]).toMatch(/= \{ (\w+), inc\(\), \1 \}/);
      }else expect(uses).toHaveLength(0);
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-captured-argument-packets-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const run=(file:string,o:string)=>execFileSync(vm,[o,file],{encoding:'utf8',timeout:5000});
      expect(run(rebuilt,'-O0')).toBe(run(original,'-'+profile.slice(0,2)));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
