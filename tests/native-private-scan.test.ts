import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
const fixture=(s:string)=>readFileSync(new URL(`./fixtures/native-private-scan/${s}`,import.meta.url));

it('pins the numeric-list and observer controls',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,file]=line.split('  ');
    expect(createHash('sha256').update(fixture(file!)).digest('hex')).toBe(sha);
  }
});
it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])(
  'restores a numeric private repeat scan and retains proxy effects in %s',profile=>{
    for(const sample of ['private','observed']){
      const bytes=fixture(`${sample}-${profile}.luauc`),r=decompile(bytes,{opcodeEncoding:'official'});
      if(!r.ok)throw Error(r.error);
      expect(r.validation).toEqual([]);
      if(profile.startsWith('O2')){
        const count=r.source.match(/^\s*scan\(/gm)?.length??0;
        if(sample==='private'){
          expect(count).toBe(2);
          const b=decompile(bytes,{opcodeEncoding:'official',recoverInlinedFunctions:false});
          if(!b.ok)throw Error(b.error);
          expect(b.source).not.toMatch(/^\s*scan\(/m);
        }else expect(count).toBe(0);
      }
      const vm=process.env.LUVEX_NATIVE_LUAU;
      if(!vm)continue;
      const dir=mkdtempSync(join(tmpdir(),'luvex-private-scan-'));
      try{
        const fn=join(dir,'script.luau'),p='-'+profile.slice(0,2);
        function run(source:string,opt=p){
          writeFileSync(fn,source);
          return execFileSync(vm!,[opt,fn],{encoding:'utf8',timeout:5000});
        }
        const b=run(fixture(sample+'.luau').toString());
        expect(run(r.source)).toBe(b);
        if(sample==='private')expect(run(r.source,'-O0')).toBe(b);
      }finally{rmSync(dir,{recursive:true,force:true});}
    }
  },
);

it.each(['O2g1','O2g2'])('recovers an erased numeric-scan argument only from its exact boolean packet in %s',profile=>{
  for(const sample of ['empty-boolean','empty-string']){
    const bytes=fixture(`${sample}-${profile}.luauc`),r=decompile(bytes,{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    const calls=r.source.match(/^\s*scan\(/gm)?.length??0;
    if(sample==='empty-boolean'){
      expect(calls).toBe(1);
      expect(r.source).toMatch(/scan\((?:\{\}|\w+), true\)/);
    }else expect(calls).toBe(0);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-empty-scan-'));
    try{
      const file=join(dir,'case.luau');
      writeFileSync(file,r.source);
      expect(execFileSync(vm,['-O0',file],{encoding:'utf8',timeout:5000})).toBe('1\n');
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
