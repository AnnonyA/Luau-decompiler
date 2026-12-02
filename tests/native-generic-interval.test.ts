import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {decompile,decodeOnly} from '../src/decompile.js';
import {nativeGenericIterationNames} from '../src/reconstruct/NumericInductionDebug.js';

const input=(name:string)=>readFileSync(new URL(`./fixtures/native-generic-interval/${name}`,import.meta.url));

it('pins generic-loop fixtures at all six native profiles',()=>{
  for(const row of input('sha256.txt').toString().trim().split('\n')){
    const [sha,path]=row.split('  ');
    expect(createHash('sha256').update(input(path!)).digest('hex')).toBe(sha);
  }
});

it.each(['O0g1','O0g2','O1g1','O1g2','O2g1','O2g2'])('keeps ordered generic-loop slots and linked names at %s',profile=>{
  const r=decompile(input(profile+'.luauc'),{opcodeEncoding:'official'});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  if(profile.endsWith('g2'))expect(r.source).toMatch(/for rowNumber, rowValue in/);
  else expect(r.source).not.toContain('rowNumber');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),'luvex-native-generic-interval-'));
  try{
    const run=(body:string)=>{
      const file=join(d,'witness.luau');
      writeFileSync(file,`local function run(...)\n${body}\nend\nlocal r=run({"north","south"})\nprint(r[1],r[2])`);
      return execFileSync(vm,[file],{encoding:'utf8',timeout:5000});
    };
    const expected=run(input('original.luau').toString());
    expect(expected).toBe('1\tnorth\n2\tsouth\nnorth\tsouth\n');
    expect(run(r.source)).toBe(expected);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it('does not use the name of hidden iterator state or a mismatched lifetime',()=>{
  const p=decodeOnly(input('O1g2.luauc'),{opcodeEncoding:'official'}).module.prototypes[0]!;
  const prep=p.instructions.find(i=>i.mnemonic.startsWith('FORGPREP'))!;
  const latch=p.instructions.find(i=>i.mnemonic==='FORGLOOP')!;
  const width=latch.aux!&255;
  const [key,value]=['rowNumber','rowValue'].map(name=>p.locals.find(l=>l.name===name)!);
  expect(width).toBe(2);
  expect(nativeGenericIterationNames(p,prep,latch)).toEqual(new Map([[key!.register,'rowNumber'],[value!.register,'rowValue']]));
  const wrong={...key!,register:prep.a+2};
  expect(nativeGenericIterationNames({...p,locals:[wrong,value!]},prep,latch)).toEqual(new Map([[value!.register,'rowValue']]));
  const short={...key!,endPc:key!.endPc-1};
  expect(nativeGenericIterationNames({...p,locals:[short,value!]},prep,latch)).toEqual(new Map([[value!.register,'rowValue']]));
  expect(nativeGenericIterationNames(p,prep,{...latch,aux:1})).toBeUndefined();
});
