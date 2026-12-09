import {expect,it} from "vitest";
import {joinEquivalentNumericPreludes} from "../src/decode/EquivalentNumericPreludes.js";
import {writeBytecode} from "../src/decode/BytecodeWriter.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {abc,ad,Opcode as n,proto} from "./helpers.ts";
const fixture=(kind:string)=>proto({
 numParams:2,maxStackSize:10,
 constants:[{kind:"number",value:2},{kind:"number",value:3},{kind:"number",value:0}],
 instructions:[
  ad(n.LOADN,2,2),ad(n.LOADN,3,1),ad(n.LOADN,4,1),ad(n.FORNPREP,2,18),ad(n.JUMPIF,0,6),
  abc(n.MODK,6,4,0),ad(n.LOADK,9,2),abc(n.MOVE,7,9),ad(n.JUMPIFNOTEQ,6,7),7,
  ad(kind==="poll"?n.JUMPBACK:n.JUMP,0,7),
  abc(n.MODK,6,4,kind==="different modulo"?1:0),ad(n.LOADN,7,kind==="different compare constant"?1:0),
  ad(kind==="different true branch"?n.JUMPIFEQ:n.JUMPIFNOTEQ,6,2),7,ad(n.JUMP,0,2),
  abc(n.SETTABLEN,4,1,0),ad(n.JUMP,0,2),
  abc(n.SETTABLEN,kind==="scratch escapes"?9:4,1,1),ad(n.JUMP,0,0),
  ad(n.LOADN,9,7),ad(n.FORNLOOP,2,-11),abc(n.RETURN,1,2),
 ]});
it.each(["same parity","different modulo","different compare constant","different true branch","scratch escapes","poll"])(
 "joins both original parity frontiers only when scratch cannot be observed (%s)",kind=>{
  const {module}=decodeBytecode(writeBytecode(fixture(kind),{version:14,typesVersion:1}),{opcodeEncoding:"official"});
  const input=module.prototypes[module.mainProtoId]!,output=joinEquivalentNumericPreludes(input);
  if(kind!=="same parity"){expect(output).toBe(input);return;}
  expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:n.JUMP,jumpTarget:11});
  expect([...output.code.slice(5)]).toEqual([...input.code.slice(5)]);
 });
