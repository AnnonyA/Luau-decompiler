import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const fixtures=new URL('./fixtures/native-scalar-local-pressure/',import.meta.url);
const file=(name:string)=>readFileSync(new URL(name,fixtures));
const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
it('pins independently authored scalar-pressure fixture bytes',()=>{
  for(const line of file('sha256.txt').toString().trim().split('\n')){
    const [sha,path]=line.split('  ');
    expect(createHash('sha256').update(file(path!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves pressure bounds and metamethod order in %s',profile=>{
  for(const name of ['fit','near-limit']){
    const r=decompile(file(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    const work=r.ast.body.statements.find(s=>s.kind==='function-decl'&&s.name==='work');
    if(work?.kind!=='function-decl')throw Error('fixture work function missing');
    if(profile==='O0g2'&&name==='fit'){
      expect(work.body.statements.filter(s=>s.kind==='local')).toHaveLength(158);
      expect(work.body.statements.some(s=>s.kind==='do')).toBe(false);
    }
    if(name==='near-limit')expect(work.body.statements.some(s=>s.kind==='do')).toBe(true);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-scalar-local-pressure-'));
    try{
      const original=join(dir,'source.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,file(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const output=name==='fit'?'4\t82\t161\t158\t15091\n':'4\t99\t196\t193\t53716\n';
      const run=(opt:string,path:string)=>execFileSync(vm,[opt,path],{encoding:'utf8',timeout:7000});
      expect(run('-'+profile.slice(0,2),original)).toBe(output);
      for(const opt of ['-O0','-O1','-O2'])expect(run(opt,rebuilt)).toBe(output);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
