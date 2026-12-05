import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';
import {recoverNativeCapturedArgumentPackets} from '../src/reconstruct/NativeCapturedArgumentPackets.ts';

const profiles=['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'];
const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-private-method-packets/${name}`,import.meta.url));
it('pins native seed bytes for the closed receiver and method lookup controls',()=>{
  for(const row of fixture('sha256.txt').toString().trim().split('\n')){
    const [sha,name]=row.split('  ');
    expect(createHash('sha256').update(fixture(name!)).digest('hex')).toBe(sha);
  }
});
it.each(profiles)('preserves NAMECALL lookup and open result arity in %s',profile=>{
  for(const name of ['closed','proxy','mutable-method']){
    const r=decompile(fixture(`${name}-${profile}.luauc`),{opcodeEncoding:'official'});
    if(!r.ok)throw Error(r.error);
    expect(r.validation).toEqual([]);
    if(profile.startsWith('O2')){
      const line=r.source.split('\n').find(s=>s.includes(':take('));
      expect(line).toBeDefined();
      if(name==='closed')expect(line).toMatch(/:take\((\w+), inc\(\), \1\)/);
      else expect(line).not.toContain('inc()');
    }
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),'luvex-private-method-packet-'));
    try{
      const original=join(dir,'original.luau'),rebuilt=join(dir,'rebuilt.luau');
      writeFileSync(original,fixture(`${name}.luau`));writeFileSync(rebuilt,r.source);
      const run=(file:string,o:string)=>execFileSync(vm,[o,file],{encoding:'utf8',timeout:5000});
      const actual=run(rebuilt,'-O0');
      expect(actual).toBe(run(original,'-'+profile.slice(0,2)));
      if(name==='closed')expect(actual).toBe('table\tnil\t3\t1\t5\t5\n');
      if(name==='proxy')expect(actual).toBe('lookup\t5\nproxy\tnil\t3\t1\t5\t5\n');
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});


it('does not move a receiver declaration ahead of a snapshot of its shadowed name',()=>{
  const r=decompile(fixture('closed-O2g2.luauc'),{opcodeEncoding:'official',recoverInlinedFunctions:false});
  if(!r.ok)throw Error(r.error);
  expect(recoverNativeCapturedArgumentPackets(r.ast,r.module)).not.toBe(r.ast);
  const copy=structuredClone(r.ast);
  const install=copy.body.statements.find(s=>s.kind==='function-decl'&&!s.local&&s.name.endsWith('.take'));
  if(install?.kind!=='function-decl')throw Error('missing native method declaration');
  const table=install.name.split('.')[0]!;
  const local=copy.body.statements.find(s=>s.kind==='local'&&s.names[0]===table);
  const packet=copy.body.statements.find(s=>s.kind==='expression-stmt'&&s.expression.kind==='call'&&
    s.expression.args[0]?.kind==='method-call');
  if(local?.kind!=='local'||packet?.kind!=='expression-stmt'||packet.expression.kind!=='call')throw Error('missing native packet');
  const inner=packet.expression.args[0];
  if(inner?.kind!=='method-call'||inner.object.kind!=='identifier')throw Error('missing receiver');
  local.names[0]='count';
  install.name='count.take';
  inner.object.name='count';
  expect(recoverNativeCapturedArgumentPackets(copy,r.module)).toBe(copy);
});
