import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-fixed-tail-declarations/${name}`,import.meta.url));
it('pins scalar and fixed-tail source witnesses and their untouched bytecode',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=line.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves evaluation order and fixed, nil-bearing results in %s',profile=>{
  for(const name of ['positive','negative']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile==='O0g2'){
      const shared=r.ast.body.statements.find(n=>n.kind==='local'&&n.names.join(',')==='a,b,c,d');
      if(name==='positive'){
        expect(shared).toMatchObject({kind:'local', values:[{kind:'call'},{kind:'call'}]});
      }else{
        expect(shared).toBeUndefined();
        expect(r.source).toContain('many)(a)');
      }
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-native-fixed-tail-'));
    try{
      const original=join(dir,'source.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const output=name==='positive'?'4\tnil\t7\tnil\tAB\t4\n':'4\tnil\t4\tnil\tAB\t4\n';
      const run=(opt:string,path:string)=>execFileSync(vm,[opt,path],{encoding:'utf8',timeout:7000});
      expect(run('-'+profile.slice(0,2),original)).toBe(output);
      for(const opt of ['-O0','-O1','-O2'])expect(run(opt,rebuilt)).toBe(output);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
