import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const fixture=(f:string)=>readFileSync(new URL(`./fixtures/native-closed-private-guard/${f}`,import.meta.url));
it('pins guard, metatable, and call-frame controls',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [sum,f]=line.split('  ');
    expect(createHash('sha256').update(fixture(f!)).digest('hex')).toBe(sum);
  }
});
it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'reuses a lexical guard only before any receiver identity can escape in %s',profile=>{
    for(const sample of ['private','observed']){
      const bytes=fixture(`${sample}-${profile}.luauc`);
      const r=decompile(bytes,{opcodeEncoding:'official'});
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      if(profile.startsWith('O2')){
        const count=r.source.match(/= supported\(\)/g)?.length??0;
        if(sample==='private'){
          expect(count).toBe(2);
          const baseline=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
          if(!baseline.ok)throw Error(baseline.error);
          expect(baseline.source).not.toContain('= supported()');
        }else{
          expect(count).toBe(0);
        }
      }
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const d=mkdtempSync(join(tmpdir(),'luvex-private-guard-'));
      try{
        const file=join(d,'harness.luau'),flag='-'+profile.slice(0,2);
        const run=(source:string,opt=flag)=>{
          writeFileSync(file,source);
          return execFileSync(vm!,[opt,file],{encoding:'utf8',timeout:5000});
        };
        const output=run(fixture(sample+'.luau').toString());
        expect(run(r.source)).toBe(output);
        if(sample==='private')expect(run(r.source,'-O0')).toBe(output);
      }finally{rmSync(d,{recursive:true,force:true});}
    }
  },
);
