import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile} from '../src/decompile.ts';

const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)('reads the callee before a metamethod changes it and again at the next call',()=>{
  const d=mkdtempSync(join(tmpdir(),'luvex-global-order-'));
  try {
    const file=join(d,'reconstructed.luau');
    const bytes=readFileSync(new URL('./fixtures/native-global-metamethod-order/global-snapshot-metamethod.luauc',import.meta.url));
    const r=decompile(bytes);
    if(!r.ok)throw new Error(r.error);
    writeFileSync(file,r.source);
    expect(execFileSync(vm!,['-O0',file],{encoding:'utf8',timeout:6000}).trim())
      .toBe('42\t7\tunm|unm|unm|old:42|new:7');
  } finally {rmSync(d,{recursive:true,force:true});}
});
