import type {DecodedInstruction} from '../decode/DecodedInstruction.js';
import {normalizationSource} from '../decode/NormalizeControlFlow.js';
import {Opcode} from '../decode/Opcode.js';
import {lineAt,type Prototype} from '../decode/Prototype.js';
import {isValidIdentifier} from './Naming.js';

function at(source:Prototype,pc:number):number {
  let lo=0,hi=source.instructions.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(source.instructions[mid]!.pc<pc)lo=mid+1;
    else hi=mid;
  }
  return source.instructions[lo]?.pc===pc?lo:-1;
}

/** Luau opens a numeric iterator's lexical label after FORNPREP and closes it
 * before FORNLOOP, not at preheader evaluation. Check the original, complete
 * pair and the actual induction register; a detached string is not enough. */
export function nativeNumericInductionName(
  prototype:Prototype,prep:DecodedInstruction|undefined,latch:DecodedInstruction|undefined,
):string|undefined {
  if(!prototype.locals.length||prep?.opcode!==Opcode.FORNPREP||
     latch?.opcode!==Opcode.FORNLOOP||prep.a!==latch.a)return;
  const source=normalizationSource(prototype);
  const prepIndex=at(source,prep.originalPc??prep.pc),latchIndex=at(source,latch.originalPc??latch.pc);
  const rawPrep=source.instructions[prepIndex],rawLatch=source.instructions[latchIndex];
  if(rawPrep?.opcode!==Opcode.FORNPREP||rawLatch?.opcode!==Opcode.FORNLOOP||
    rawPrep.a!==prep.a||rawLatch.a!==prep.a||latchIndex<=prepIndex+1||latchIndex-prepIndex>4096)return;
  const begin=source.instructions[prepIndex+1]!, register=prep.a+2;
  if(rawPrep.jumpTarget!==rawLatch.pc+rawLatch.width||rawLatch.jumpTarget!==begin.pc||
    rawPrep.pc+rawPrep.width!==begin.pc)return;
  const openLine=lineAt(source,rawPrep.pc);
  if(openLine===undefined||openLine<=0||openLine!==lineAt(source,rawLatch.pc))return;
  const ranges=source.locals.filter(l=>l.register===register&&l.startPc<rawLatch.pc&&l.endPc>begin.pc);
  if(ranges.length!==1)return;
  const range=ranges[0]!;
  if(range.startPc!==begin.pc||range.endPc!==rawLatch.pc||!isValidIdentifier(range.name))return;
  for(let i=prepIndex+1;i<latchIndex;i++)
    if(source.instructions[i]!.uses.includes(register))return range.name;
}

function isGenericPrep(op:Opcode):boolean {
  return op===Opcode.FORGPREP||op===Opcode.FORGPREP_INEXT||op===Opcode.FORGPREP_NEXT;
}

/** The result slots of FORGLOOP are assigned at the latch but their lexical
 * ranges cover the body. Require the same raw iterator pair and slot, not the
 * string name of another iterator or a temporary in that physical register. */
export function nativeGenericIterationNames(
  prototype:Prototype,prep:DecodedInstruction|undefined,latch:DecodedInstruction|undefined,
):Map<number,string>|undefined {
  if(!prototype.locals.length||!prep||!isGenericPrep(prep.opcode)||latch?.opcode!==Opcode.FORGLOOP||prep.a!==latch.a)return;
  const source=normalizationSource(prototype);
  const prepIndex=at(source,prep.originalPc??prep.pc),latchIndex=at(source,latch.originalPc??latch.pc);
  const rawPrep=source.instructions[prepIndex],rawLatch=source.instructions[latchIndex];
  if(!rawPrep||!isGenericPrep(rawPrep.opcode)||rawLatch?.opcode!==Opcode.FORGLOOP||
    rawPrep.a!==prep.a||rawLatch.a!==prep.a||latchIndex<=prepIndex+1||latchIndex-prepIndex>4096)return;
  const count=(rawLatch.aux??0)&0xff;
  if(count<1||count!==((latch.aux??0)&0xff))return;
  const body=source.instructions[prepIndex+1]!;
  if(rawPrep.jumpTarget!==rawLatch.pc||rawLatch.jumpTarget!==body.pc||rawPrep.pc+rawPrep.width!==body.pc)return;
  const sourceLine=lineAt(source,rawPrep.pc);
  if(sourceLine===undefined||sourceLine<=0||sourceLine!==lineAt(source,rawLatch.pc))return;
  const ranges=new Map<number,Array<Prototype['locals'][number]>>();
  for(const l of source.locals){
    if(l.register<prep.a+3||l.register>=prep.a+3+count||l.startPc>=rawLatch.pc||l.endPc<=body.pc)continue;
    const group=ranges.get(l.register);
    if(group)group.push(l);
    else ranges.set(l.register,[l]);
  }
  const names=new Map<number,string>();
  for(const [reg,group] of ranges){
    const range=group[0]!;
    if(group.length===1&&range.startPc===body.pc&&range.endPc===rawLatch.pc&&isValidIdentifier(range.name))
      names.set(reg,range.name);
  }
  return names.size?names:undefined;
}
