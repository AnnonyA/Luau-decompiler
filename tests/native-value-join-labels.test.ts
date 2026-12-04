import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import {decompile} from '../src/decompile.js';

const read=(f:string)=>readFileSync(new URL('./fixtures/native-value-join-labels/'+f,import.meta.url));
it.each(['O0g1+r1','O0g2+r1','O1g2+r1','O2g2+r1'])('keeps the exact value-join label, without naming a previous capture (%s)',profile=>{
  const file=profile+'.luauc', bytes=read(file);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    read('sha256.txt').toString().split('\n').find(row=>row.endsWith('  '+file))?.split(' ')[0]);
  const out=decompile(bytes,{opcodeEncoding:'official'});
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  if(profile.includes('g2')) {
    expect(out.source).toContain('local choice = p and q or r');
    expect(out.source).toContain('local fallback = p and (q or r)');
    expect(out.source).toContain('return choice, fallback, choice, fallback, nil');
    expect(out.source.match(/\blocal signal\b/g)).toHaveLength(1);
    expect(out.source).toContain('signal = q');
  } else {
    expect(out.source).not.toMatch(/\blocal (choice|fallback|signal)\b/);
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),'luvex-value-join-labels-'));
  try {
    const path=join(dir,'entry.luau');
    const run=(text:string|Buffer)=>{
      writeFileSync(path,text);
      return execFileSync(vm,[path]);
    };
    expect(run(out.source)).toEqual(run(read('branches.luau')));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
