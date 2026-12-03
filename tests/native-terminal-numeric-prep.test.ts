import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { writeBytecode } from '../src/decode/BytecodeWriter.ts';
import { decompile } from '../src/decompile.ts';
import { abc, ad, Opcode, proto } from './helpers.ts';

const make = () => {
  const n = Opcode;
  const body=proto({numParams:2,maxStackSize:6,instructions:[
    ad(n.LOADN,2,1), ad(n.LOADN,3,1), abc(n.MOVE,4,0,0),
    ad(n.FORNPREP,2,6),          // skip -> 10
    ad(n.JUMPIFNOT,1,3),         // alternate -> 8
    abc(n.LOADNIL,5,0,0), abc(n.RETURN,5,2,0),
    abc(n.NOP,0,0,0),
    ad(n.LOADN,5,17), abc(n.RETURN,5,2,0),
    ad(n.LOADN,5,23), abc(n.RETURN,5,2,0),
  ]});
  return writeBytecode(proto({children:[body],instructions:[
    ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2,0),
  ]}));
};
const rebuilt=()=>{
  const r=decompile(make());if(!r.ok)throw new Error(r.error);
  return r.source;
};
it('returns one value from either terminal arm of a latchless numeric prep',()=>{
  const source=rebuilt();
  expect(source).toMatch(/for \w+ = \w+, 1 do/);
  expect(source).toMatch(/return (?:nil|if \w+ then nil else 17)/);
  expect(source).toContain('17');
  expect(source).toContain('return 23');
});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps nil arity and does not execute a skipped numeric body',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-terminal-numeric-prep-'));
  try{
    const file=join(dir,'probe.luau');
    writeFileSync(file,`
local run=assert(loadstring(${JSON.stringify(rebuilt())}))()
local function observe(...)
    print(select("#",...),...)
end
observe(run(1,true))
observe(run(1,false))
observe(run(2,true))
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:'utf8',timeout:6000}))
      .toBe('1\tnil\n1\t17\n1\t23\n');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
