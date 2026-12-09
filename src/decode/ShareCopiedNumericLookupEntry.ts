import {buildControlFlowGraph,type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const truthTest=(op:DecodedInstruction)=>op.opcode===Opcode.JUMPIF||op.opcode===Opcode.JUMPIFNOT;
const inertJump=(op:DecodedInstruction)=>op.opcode===Opcode.JUMP||op.opcode===Opcode.JUMPX;
const next=(op:DecodedInstruction)=>op.pc+op.width;

/** Join a split first trip to its actual latch entry when every first-trip
 * arm performs the same indexed read and copy. Account for short-lived
 * extra moves without treating repeated truth tests or VM top as reads
 * of stale registers on impossible paths. */
export function shareCopiedNumericLookupEntry(proto:Prototype, directOnly=false):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>8192||
    !ops.some(i=>i.opcode===Opcode.FORNPREP)||!ops.some(i=>i.opcode===Opcode.FORNLOOP))return proto;
  const cfg=buildControlFlowGraph(proto),blocks=cfg.blocks;
  const at=new Map(ops.map(op=>[op.pc,op]));
  const refs=new Set(ops.flatMap(op=>op.capture?.type===CaptureType.REF?[op.capture.source]:[]));
  const start=(id:number|undefined)=>blocks[id??-1]?.startPc;
  const latches=blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  const edits=new Map<number,number>();
  let attempts=0;

  function afterJumpChain(pc:number|undefined) {
    for(let n=0;pc!==undefined&&n<6;n++){
      const op=at.get(pc);
      if(!op)return;
      if(inertJump(op))pc=op.jumpTarget;
      else return pc;
    }
  }

  function scratchUnread(first:number,slot:number):boolean {
    if(refs.has(slot))return false;
    const queue:Array<[number,number,boolean,number]>=[[first,-1,false,-1]];
    const seen=new Set<string>();
    for(let n=0;n<queue.length;n++){
      const [pc,guard,truth,top]=queue[n]!;
      const key=[pc,guard,truth,top].join(":");
      if(seen.has(key))continue;
      if(seen.size>=1024)return false;
      seen.add(key);
      const op=at.get(pc);
      if(!op||op.uses.includes(slot)||
        op.capture&&op.capture.type!==CaptureType.UPVAL&&op.capture.source===slot||
        op.opcode===Opcode.NATIVECALL||op.opcode===Opcode.BREAK||
        op.opcode===Opcode.FASTCALL||op.opcode===Opcode.FASTPCALL)return false;
      const open=op.call?.argumentCount==="multret"&&slot>op.a||
        op.opcode===Opcode.RETURN&&op.b===0&&slot>=op.a||
        op.opcode===Opcode.SETLIST&&op.c===0&&slot>=op.b;
      if(open&&(top<0||top>slot))return false;
      if(op.defs.includes(slot)&&op.jumpTarget===undefined&&op.call?.resultCount!=="multret"&&
        !(op.opcode===Opcode.GETVARARGS&&op.b===0))continue;
      if(truthTest(op)&&op.jumpTarget!==undefined){
        for(const [to,value] of [[op.jumpTarget,op.opcode===Opcode.JUMPIF],[next(op),op.opcode===Opcode.JUMPIFNOT]] as const){
          if(guard===op.a&&truth!==value)continue;
          queue.push([to,refs.has(op.a)?-1:op.a,value,-1]);
        }
        continue;
      }
      const keep=guard>=0&&!op.defs.includes(guard)&&!op.call&&!op.capture&&
        !isFastCall(op.opcode)&&op.opcode!==Opcode.GETVARARGS;
      const newTop=op.call?.resultCount==="multret"||op.opcode===Opcode.GETVARARGS&&op.b===0?op.a:
        inertJump(op)||op.opcode===Opcode.NOP?top:-1;
      for(const to of successors(op,next(op)))queue.push([to,keep?guard:-1,truth,newTop]);
      if(isFastCall(op.opcode)&&op.jumpTarget!==undefined)queue.push([op.jumpTarget,-1,false,-1]);
    }
    return true;
  }

  function proveGate(gate:DecodedInstruction,hot:BasicBlock,lookup:DecodedInstruction,move:DecodedInstruction,join:number) {
    const original=Array.from({length:proto.maxStackSize},(_,r)=>r);
    const loaded=proto.maxStackSize;
    const afterLookup=original.map((sym,r)=>refs.has(r)?loaded+1+r:sym);
    afterLookup[lookup.a]=loaded;
    const expected=afterLookup.slice();
    expected[move.a]=afterLookup[move.b]!;
    const queue=[{pc:gate.pc,step:0,loaded:false,regs:original,known:new Map<number,boolean>()}];
    const diff=new Set<number>();
    let paths=0;
    for(let n=0;n<queue.length;n++){
      let {pc,step,loaded:seenLookup,regs,known}=queue[n]!;
      for(;;){
        if(pc===join){
          if(!seenLookup)return false;
          for(let r=0;r<regs.length;r++)if(regs[r]!==expected[r])diff.add(r);
          paths++;break;
        }
        if(step++>=24||queue.length>12||pc===hot.startPc)return false;
        const op=at.get(pc);
        if(!op)return false;
        if(inertJump(op)&&op.jumpTarget!==undefined){pc=op.jumpTarget;continue;}
        if(op.opcode===Opcode.NOP){pc=next(op);continue;}
        if(truthTest(op)&&op.jumpTarget!==undefined) {
          const sym=regs[op.a];
          if(sym===undefined)return false;
          const taken=op.opcode===Opcode.JUMPIF;
          if(known.has(sym)){pc=known.get(sym)===taken?op.jumpTarget:next(op);continue;}
          queue.push({pc:op.jumpTarget,step,loaded:seenLookup,regs:regs.slice(),known:new Map([...known,[sym,taken]])});
          known=new Map([...known,[sym,!taken]]);pc=next(op);continue;
        }
        if(op.opcode===Opcode.MOVE&&!refs.has(op.a)&&regs[op.b]!==undefined){
          regs=regs.slice();regs[op.a]=regs[op.b]!;pc=next(op);continue;
        }
        if(!seenLookup&&op.rawWord===lookup.rawWord&&!refs.has(op.a)&&
          regs[op.b]===original[op.b]&&regs[op.c]===original[op.c]){
          regs=regs.slice();
          for(const r of refs)regs[r]=afterLookup[r]!;
          regs[op.a]=loaded;seenLookup=true;pc=next(op);continue;
        }
        return false; // no intervening effect, poll, closure, or register definition
      }
    }
    return paths>0&&diff.size<=4&&[...diff].every(r=>scratchUnread(join,r));
  }

  for(const preheader of blocks){
    const prep=preheader.instructions.at(-1);
    if(preheader.unreachable||prep?.opcode!==Opcode.FORNPREP)continue;
    const entry=blocks[preheader.fallthrough??-1];
    if(!entry||entry.predecessors.length!==1||entry.predecessors[0]!==preheader.id)continue;
    const gate=entry.instructions[0];
    if(!directOnly&&(!gate||entry.instructions.length!==1||!truthTest(gate)))continue;
    if(directOnly&&(entry.instructions.length!==2||gate?.opcode!==Opcode.MOVE))continue;
    const exit=afterJumpChain(start(preheader.branch));
    if(exit===undefined)continue;
    const matches=latches.filter(b=>b.instructions.at(-1)!.a===prep.a&&afterJumpChain(start(b.fallthrough))===exit);
    if(matches.length!==1)continue;
    const latch=matches[0]!;
    const hot=blocks[latch.branch??-1];
    if(!hot||hot===entry||hot.predecessors.length!==1||hot.predecessors[0]!==latch.id)continue;
    if(directOnly) {
      // Layout can duplicate the first effectful lookup just before a
      // nested loop. The numeric step enters its copy on later trips.
      const [scratch,first]=entry.instructions, [lookup,jump]=hot.instructions;
      if(entry.instructions.length!==2||hot.instructions.length!==2||
        scratch?.opcode!==Opcode.MOVE||first?.opcode!==Opcode.GETTABLE||
        lookup?.rawWord!==first.rawWord||!jump||!inertJump(jump)||
        entry.successors.length!==1||start(entry.successors[0])!==jump.jumpTarget||
        jump.jumpTarget===exit||jump.jumpTarget===hot.startPc||
        [first.a,first.b,first.c,prep.a,prep.a+1,prep.a+2].includes(scratch.a)||
        ops.some(op=>isFastCall(op.opcode)&&op.jumpTarget!==undefined&&
          op.pc<scratch.pc&&op.jumpTarget>=scratch.pc))continue;
      if(++attempts>8)break;
      if(!scratchUnread(hot.startPc,scratch.a))continue;
      const offset=hot.startPc-scratch.pc-1;
      if(offset>=0&&offset<=32767) {
        edits.set(scratch.pc,encodeAd(Opcode.JUMP,0,offset));
        edits.set(first.pc,Opcode.NOP);
      }
      continue;
    }
    if(!gate||entry.instructions.length!==1||!truthTest(gate)||hot.instructions.length!==3)continue;
    const [lookup,move,jump]=hot.instructions;
    if(lookup?.opcode!==Opcode.GETTABLE||move?.opcode!==Opcode.MOVE||!jump||!inertJump(jump)||
      refs.has(lookup.a)||refs.has(move.a)||jump.jumpTarget===undefined||
      jump.jumpTarget===hot.startPc||jump.jumpTarget===exit)continue;
    if(ops.some(op=>isFastCall(op.opcode)&&op.jumpTarget!==undefined&&
      op.pc<gate.pc&&op.jumpTarget>=gate.pc))continue;
    if(++attempts>8)break;
    if(!proveGate(gate,hot,lookup,move,jump.jumpTarget))continue;
    const offset=hot.startPc-gate.pc-1;
    if(offset>=0&&offset<=32767)edits.set(gate.pc,encodeAd(Opcode.JUMP,0,offset));
  }
  if(!edits.size)return proto;
  const code=proto.code.slice();
  for(const [pc,word] of edits)code[pc]=word;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const op of instructions){const old=at.get(op.pc);op.originalPc=old?.originalPc??old?.pc;}
  return {...proto,code,instructions};
}
