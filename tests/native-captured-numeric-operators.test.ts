import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-captured-numeric-operators/${name}`,import.meta.url));
it('pins the native arithmetic packets and distinct before-write snapshot bytes',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves the raw operand positions and snapshot timing in %s',profile=>{
  for(const name of ['ordered','snapshot']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')){
      if(name==='ordered'){
        expect(r.source).toMatch(/print\((\w+) - inc\(\), \1\)/);
        expect(r.source).toMatch(/print\(inc\(\) - (\w+), \1\)/);
        expect(r.source).toMatch(/print\((\w+) \+ inc\(\), \1\)/);
        expect(r.source).toMatch(/print\(inc\(\) \* (\w+), \1\)/);
        expect(r.source).toMatch(/print\((\w+) \/ inc\(\), \1\)/);
        expect(r.source).toMatch(/print\(inc\(\) \/\/ (\w+), \1\)/);
        expect(r.source).toMatch(/print\((\w+) % inc\(\), \1\)/);
        expect(r.source).toMatch(/print\(inc\(\) \^ (\w+), \1\)/);
      }else{
        const writes=r.source.split('\n').filter(s=>/^\w+ \+= 4$/.test(s));
        expect(writes.length).toBeGreaterThanOrEqual(2);
        expect(r.source).toMatch(/print\((\w+) \+ \1, \1\)/);
      }
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-captured-numeric-operator-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));
      writeFileSync(rebuilt,r.source);
      const run=(file:string,o:string)=>execFileSync(vm,[o,file],{encoding:'utf8',timeout:5000});
      const wanted=name==='ordered'?'0\t5\n0\t5\n10\t5\n25\t5\n1\t5\n1\t5\n0\t5\n3125\t5\n':'-4\t5\n0\t5\n18\t9\n';
      expect(run(original,'-'+profile.slice(0,2))).toBe(wanted);
      for(const opts of ['-O0','-O1','-O2'])expect(run(rebuilt,opts)).toBe(wanted);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
