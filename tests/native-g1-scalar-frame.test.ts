import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const fixture=(name:string,work:string)=>readFileSync(new URL(`./fixtures/${work}/${name}`,import.meta.url));
it('pins the overwritten-slot negative control',()=>{
  const work='native-g1-scalar-frame';
  for(const line of fixture('sha256.txt',work).toString().trim().split('\n')){
    const [sha,name]=line.split('  ');
    expect(createHash('sha256').update(fixture(name!,work)).digest('hex')).toBe(sha);
  }
});
it.each(['O0g1','O1g1','O2g1'])('recognizes only dedicated slots and preserves metamethod order in %s',profile=>{
  for(const name of ['fit','overwrite','near-limit']){
    const work=name==='overwrite'?'native-g1-scalar-frame':'native-scalar-local-pressure';
    const r=decompile(fixture(`${name}-${profile}.luauc`,work),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    const fn=r.ast.body.statements.find(s=>s.kind==='function-decl'&&s.name==='work');
    if(fn?.kind!=='function-decl')throw Error('fixture scalar function missing');
    if(name==='fit'&&profile==='O0g1'){
      expect(fn.body.statements.filter(s=>s.kind==='local')).toHaveLength(158);
      expect(fn.body.statements.some(s=>s.kind==='do')).toBe(false);
    }
    if(name!=='fit')expect(fn.body.statements.some(s=>s.kind==='do')).toBe(true);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-native-g1-scalar-'));
    try{
      const original=join(dir,'source.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`,work));writeFileSync(rebuilt,r.source);
      const outputs={fit:'4\t82\t161\t158\t15091\n',overwrite:'13\t82\t161\t158\t15091\n','near-limit':'4\t99\t196\t193\t53716\n'};
      const run=(opt:string,path:string)=>execFileSync(vm,[opt,path],{encoding:'utf8',timeout:7000});
      expect(run('-'+profile.slice(0,2),original)).toBe(outputs[name as keyof typeof outputs]);
      for(const opt of ['-O0','-O1','-O2'])expect(run(opt,rebuilt)).toBe(outputs[name as keyof typeof outputs]);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
