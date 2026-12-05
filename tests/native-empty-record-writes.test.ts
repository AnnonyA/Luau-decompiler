import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.js';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const file=(name:string)=>readFileSync(new URL(`./fixtures/native-empty-record-writes/${name}`,import.meta.url));
it('pins the explicit, literal, and sequential record write programs',()=>{
  for(const row of file('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(file(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves key/RHS order and late stores in %s',profile=>{
  for(const name of ['stores','literal','sequential','swap']){
    const r=decompile(file(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile==='O0g2'){
      const record=r.ast.body.statements.find(s=>s.kind==='local'&&s.names[0]==='record');
      if(record?.kind!=='local'||record.values[0]?.kind!=='table')throw Error('record allocation missing');
      if(name==='stores'||name==='swap')expect(record.values[0].fields).toHaveLength(0);
      if(name==='literal')expect(record.values[0].fields.length).toBeGreaterThan(0);
      const parallel=r.ast.body.statements.some(s=>s.kind==='assign'&&s.targets.length===2&&
        s.targets.every(t=>t.kind==='property'));
      if(name!=='literal')expect(parallel).toBe(name==='stores'||name==='swap');
      if(name==='swap')expect(r.source).toMatch(/^a, b = tap\("B2", b\), tap\("A2", a\)/m);
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-empty-record-writes-'));
    try{
      const original=join(dir,'source.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,file(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const opt='-'+profile.slice(0,2);
      const run=(o:string,p:string)=>execFileSync(vm,[o,p],{encoding:'utf8',timeout:7000});
      const wanted=name==='sequential'?'8\t3\t3\tKVAXY\n':
        name==='swap'?'8\t5\t3\tKVABB2A2XY\t5\t3\n':'8\t3\t5\tKVABXY\n';
      expect(run(opt,original)).toBe(wanted);
      for(const o of ['-O0','-O1','-O2'])expect(run(o,rebuilt)).toBe(wanted);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
