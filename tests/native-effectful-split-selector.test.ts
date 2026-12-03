import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeBytecode } from '../src/decode/Decoder.ts';
import { normalizeControlFlow } from '../src/decode/NormalizeControlFlow.ts';
import { Opcode } from '../src/decode/Opcode.ts';
import { decompile } from '../src/decompile.ts';

const read=(file:string)=>readFileSync(new URL('./fixtures/native-effectful-split-selector/'+file,import.meta.url));
const bytes=()=>read('probe.O0g1+x7.luauc');
it('normalizes a real split of an effectful native property read',()=>{
  expect(createHash('sha256').update(bytes()).digest('hex')).toBe(read('sha256.txt').toString().split('  ')[0]);
  const {module}=decodeBytecode(bytes()), proto=module.prototypes[0]!;
  const early=proto.instructions.find(i=>i.opcode===Opcode.GETTABLEKS&&i.a===proto.maxStackSize-1&&
    proto.constants[i.aux??-1]?.kind==='string'&&
    (proto.constants[i.aux??-1] as {value:string}).value==='answer1');
  expect(early).toBeDefined();
  const normalized=normalizeControlFlow(module).prototypes[proto.id]!;
  expect(normalized.instructions.some(i=>i.opcode===Opcode.GETTABLEKS&&(i.originalPc??i.pc)===early!.pc)).toBe(false);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)('keeps one __index event, both guard outcomes and exact thrown identity',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luvex-effectful-selector-'));
  try {
    const file=join(dir,'probe.luau');
    const run=(source:string)=>{
      writeFileSync(file,source);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,['-O0',file],{encoding:'utf8',timeout:6000});
    };
    const result=decompile(bytes());
    if(!result.ok)throw new Error(result.error);
    const expected='true\tanswer1\ttrue\t1\ntrue\tanswer1\tfalse\t1\nfalse\ttrue\ttrue\t1\nfalse\ttrue\tfalse\t1\n';
    expect(run(read('probe.luau').toString())).toBe(expected);
    expect(run(result.source)).toBe(expected);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
