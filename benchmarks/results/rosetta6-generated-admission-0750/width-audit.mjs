import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {BytecodeReader} from '../../gauntlet-lazy-tables/dist/decode/BytecodeReader.js';
import {opcodeDescriptor, opcodeName, instructionWidth, insnOp, insnA, insnB, insnC, jumpTarget, Opcode} from '../../gauntlet-lazy-tables/dist/decode/Opcode.js';

const [, , file, expectedHash] = process.argv;
const bytes = readFileSync(file);
const sha = createHash('sha256').update(bytes).digest('hex');
if (sha !== expectedHash) throw Error('wrong frozen input');
const r = new BytecodeReader(bytes, {});
const version = r.u8(), typesVersion = r.u8();
if (version !== 14 || typesVersion !== 3) throw Error('unexpected version');
const strings = r.varint();
for (let i=0; i<strings; i++) {const n=r.varint(); r.skipTo(r.offset+n);}
for (let i=0, n; (n=r.u8())!==0; i++) {
  if (i===256) throw Error('too many remaps');
  r.varint();
}
const count = r.varint(), frames=[];
for (let id=0; id<count; id++) {
  const length=r.varint(), end=r.offset+length;
  r.skipTo(r.offset+5);
  const typeLength=r.varint(); r.skipTo(r.offset+typeLength);
  const words=r.varint();
  if (r.offset + words*4 >= end || end > bytes.length) throw Error('frame boundary');
  const freq=new Map(), widths=new Map();
  let ops=0, neutral=0, selfMove=0, nextJump=0;
  for (let pc=0; pc<words;) {
    const word=r.u32(), op=insnOp(word), desc=opcodeDescriptor(op);
    if(!desc) throw Error('opcode '+op);
    const width=instructionWidth(op), name=opcodeName(op);
    if (pc+width>words) throw Error('truncated AUX');
    ops++;
    if (op===Opcode.CALL || op===Opcode.SETLIST || op===Opcode.RETURN) {
      const shape = name + " B=" + (op===Opcode.SETLIST ? "*" : insnB(word)) + " C=" + insnC(word);
      widths.set(shape, (widths.get(shape)??0)+1);
    }
    freq.set(name,(freq.get(name)??0)+1);
    if(op===Opcode.NOP) neutral++;
    if(op===Opcode.MOVE && insnA(word)===insnB(word)) selfMove++;
    if(op===Opcode.JUMP && jumpTarget(word,pc)===pc+1) nextJump++;
    for(let x=1;x<width;x++) r.u32();
    pc+=width;
  }
  const constants=r.varint();
  if (words > 500000) {
    frames.push({id, words, ops, aux:words-ops, constants, nop:neutral, selfMove, nextJump,
      withoutEvenAllThree:ops-neutral-selfMove-nextJump,
      packets:Object.fromEntries(widths), opcodeCounts:Object.fromEntries([...freq].sort((a,b)=>b[1]-a[1]))});
  }
  r.skipTo(end);
}
const main=r.varint(); if (main>=count || !r.atEnd) throw Error('unexpected trailer');
console.log(JSON.stringify({sha,version,typesVersion,prototypeCount:count,frames},null,2));
