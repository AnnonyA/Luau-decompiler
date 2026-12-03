import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const bytes=readFileSync(new URL('./fixtures/native-observed-global-reload/observed-global-reload.luauc',import.meta.url));
it('distinguishes a global reread from reusing the tested value',()=>{
  const r=decompile(bytes);
  if(!r.ok)throw new Error(r.error);
  expect(r.source).toMatch(/if probe then probe else "fallback"/);
  expect(r.source).toMatch(/return probe or "fallback"/);
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('executes both conditional reads but keeps native short circuit to one',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-observed-reload-'));
  try {
    const f=join(dir,'out.luau'),r=decompile(bytes);
    if(!r.ok)throw new Error(r.error);
    writeFileSync(f,r.source);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',f],{encoding:'utf8',timeout:6000}).trim()).toBe('false\t2\ntrue\t1');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
