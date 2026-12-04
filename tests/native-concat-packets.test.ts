import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

it('keeps a separately compiled right-hand concat apart from one native pack',()=>{
  const file = readFileSync(new URL('./fixtures/native-concat-packets/packet-O0g2.luauc',import.meta.url));
  const r = decompile(file, {interpolatedStrings:false});
  if (!r.ok) throw new Error(r.error);
  expect(r.source).toMatch(/function grouped\(a, b, c\)\s+return a \.\. \(b \.\. c\)/);
  expect(r.source).toMatch(/function flat\(a, b, c\)\s+return a \.\. b \.\. c/);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('matches the authored concat metamethod trace',()=>{
  const original = fileURLToPath(new URL('./fixtures/native-concat-packets/packet-source.luau',import.meta.url));
  const r = decompile(readFileSync(new URL('./fixtures/native-concat-packets/packet-O0g2.luauc',import.meta.url)));
  if (!r.ok) throw new Error(r.error);
  const dir = mkdtempSync(join(tmpdir(),'luvex-concat-'));
  const output = join(dir,'roundtrip.luau');
  try {
    writeFileSync(output,r.source);
    const run = (path:string) => execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',path],{encoding:'utf8',timeout:5000});
    const expected = 'combined\tcombined\ttable,table|table,string|table,table|table,string\n';
    expect(run(original)).toBe(expected);
    expect(run(output)).toBe(expected);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
