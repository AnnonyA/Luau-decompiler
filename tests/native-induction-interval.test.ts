import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {nativeNumericInductionName} from '../src/reconstruct/NumericInductionDebug.js';
const input=(name:string)=>readFileSync(new URL(`./fixtures/native-induction-interval/${name}`,import.meta.url));

it('pins all native fixture inputs',()=>{
  for(const row of input('sha256.txt').toString().trim().split('\n')){
    const [sha,path]=row.split('  ');
    expect(createHash('sha256').update(input(path!)).digest('hex')).toBe(sha);
  }
});

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])('preserves only the linked native induction spelling under %s',profile=>{
  const r=decompile(input(profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile.endsWith('g2'))expect(r.source).toMatch(/for scaleFactor =/);
  else expect(r.source).not.toContain('scaleFactor');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),'luvex-native-induction-interval-'));
  try{
    const run=(body:string)=>{
      const p=join(d,'witness.luau');
      writeFileSync(p,`local function run(...)\n${body}\nend\nprint("result",run(4))\nprint("zero",run(0))`);
      return execFileSync(vm,[p],{encoding:'utf8',timeout:5000});
    };
    const expected=run(input('original.luau').toString());
    expect(expected).toBe('30\nresult\t30\n0\nzero\t0\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it('refuses same-spelling labels in an unrelated slot or a different lifetime',()=>{
  const p=decodeOnly(input('O1g2.luauc'),{opcodeEncoding:'official'}).module.prototypes[0]!;
  const prep=p.instructions.find(i=>i.mnemonic==='FORNPREP')!;
  const latch=p.instructions.find(i=>i.mnemonic==='FORNLOOP')!;
  const label=p.locals.find(l=>l.name==='scaleFactor')!;
  expect(nativeNumericInductionName(p,prep,latch)).toBe('scaleFactor');
  expect(nativeNumericInductionName({...p,locals:[{...label,register:label.register-1}]},prep,latch)).toBeUndefined();
  expect(nativeNumericInductionName({...p,locals:[{...label,endPc:label.endPc-1}]},prep,latch)).toBeUndefined();
  expect(nativeNumericInductionName({...p,locals:[label,{...label,name:'other'}]},prep,latch)).toBeUndefined();
});
