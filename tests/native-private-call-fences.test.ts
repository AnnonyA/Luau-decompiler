import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-private-call-fences/${name}`,import.meta.url));
it('pins the private, captured, and escaping callee bytecodes',()=>{
  for(const line of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=line.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves observable call names, fixed arity and captured identity in %s',profile=>{
  for(const name of ['private','captured','escape']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(name==='private'&&!profile.startsWith('O0')){
      expect(r.source).toMatch(/^pick = pick$/m);
      expect(r.source).not.toContain('true and pick');
    }else expect(r.source).not.toMatch(/^\s*pick = pick$/m);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-local-call-fence-'));
    try{
      const original=join(dir,'source.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const run=(opt:string,path:string)=>execFileSync(vm,[opt,path],{encoding:'utf8',timeout:7000});
      const opt='-'+profile.slice(0,2);
      const target=run(opt,original);
      expect(run(opt,rebuilt)).toBe(target);
      if(name==='private'){
        expect(target).toBe('pick\tpick\tpick\t2\t3\t4\n');
        for(const o of ['-O0','-O1','-O2'])expect(run(o,rebuilt)).toBe(target);
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

it.each(['O0g1','O0g2'])('consolidates only metadata fences, not explicit source guards (%s)',profile=>{
  for(const [name,eligible] of [['private-direct',true],['private',false]] as const){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(/^pick = pick$/m.test(r.source)).toBe(eligible);
    expect(r.source.includes('true and pick')).toBe(!eligible);
  }
});
