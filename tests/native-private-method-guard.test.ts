import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-private-method-guard/${name}`,import.meta.url));
it('pins all stock-compiler bytecode and source controls',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('retains captures, argument order and private method frame controls in %s',profile=>{
  for(const name of ['closed','observed','rewritten','packet']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')){
      const call=r.source.split('\n').find(l=>(l.includes('table.concat')||l.includes('makePacket'))&&l.includes('choose()'));
      if(name==='closed'||name==='packet')expect(call).toBeDefined();
      else expect(call).toBeUndefined();
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-private-method-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const run=(f:string,o:string)=>execFileSync(vm,[o,f],{encoding:'utf8',timeout:5000});
      const expected=run(original,'-'+profile.slice(0,2));
      expect(run(rebuilt,'-O0')).toBe(expected);
      if(name==='packet')expect(expected).toBe('arg\t7\ngreen\t3\tnil\t7\tnil\narg\t8\nred\t3\tnil\t8\tnil\narg\t9\ngreen\t3\tnil\t9\tnil\n');
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
