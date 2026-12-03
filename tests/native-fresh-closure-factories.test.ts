import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

it.each([['factory-counter-mini',true],['factory-param-mini',false]] as const)(
  'reuses only the proven zero-arg fresh allocator for %s', (name,expected)=>{
    const bytes=readFileSync(new URL(`./fixtures/fresh-native-factory/${name}.O2g2+t1+y1.luauc`,import.meta.url));
    const r=decompile(bytes);
    if(!r.ok) throw new Error(r.error);
    const calls=r.source.match(/\bfactory\(\)/g)?.length??0;
    expect(calls).toBe(expected?3:0);
    const f=r.source.match(/function\(/g)?.length??0;
    expect(f).toBe(expected?1:3);
  },
);

const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)('keeps independently mutable counters and fresh closure identities',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-factory-proof-'));
  const file=join(dir,'roundtrip.luau');
  try {
    for(const [fixture,expected] of [
      ['factory-counter-mini','1\t2\t1\tfalse\t3'],
      ['factory-param-mini','1\t2\t10\tfalse\t3'],
    ]){
      const r=decompile(readFileSync(new URL(`./fixtures/fresh-native-factory/${fixture}.O2g2+t1+y1.luauc`,import.meta.url)));
      if(!r.ok) throw new Error(r.error);
      writeFileSync(file,r.source);
      expect(execFileSync(vm!,['-O2',file],{encoding:'utf8',timeout:6000}).trim()).toBe(expected);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
