import {buildControlFlowGraph,type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const equal=(a:DecodedInstruction,b:DecodedInstruction)=>
  a.rawWord===b.rawWord&&a.aux===b.aux;

function readTypePacket(block:BasicBlock) {
  const [read,fast,move,load,call,test]=block.instructions;
  if (block.instructions.length!==6||
    read?.opcode!==Opcode.GETTABLE||fast?.opcode!==Opcode.FASTCALL1||
    move?.opcode!==Opcode.MOVE||load?.opcode!==Opcode.GETIMPORT||
    call?.opcode!==Opcode.CALL||test?.opcode!==Opcode.JUMPXEQKS||
    fast.b!==read.a||move.b!==read.a||move.a!==call.a+1||load.a!==call.a||
    call.b!==2||call.c!==2||test.a!==call.a||fast.jumpTarget!==test.pc) return;
  return {body:[read,fast,move,load,call],test};
}

function readRemainder(block:BasicBlock) {
  const [op,jump]=block.instructions;
  if (op?.opcode!==Opcode.MODK||block.successors.length!==1||
    (block.instructions.length!==1&&(block.instructions.length!==2||
      (jump?.opcode!==Opcode.JUMP&&jump?.opcode!==Opcode.JUMPX)))) return;
  return {op,target:block.successors[0]};
}

/** A split first trip can select between exact copies of a typed lookup
 * that compare the same value and rejoin on both outcomes. Route the
 * first trip to the real latch entry. Keep the lookup and its fallback
 * call, the remainder (which can have effects), and both native exits. */
export function shareCopiedNumericPretests(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>8192||
    !ops.some(op=>op.opcode===Opcode.FORNPREP)||
    !ops.some(op=>op.opcode===Opcode.FASTCALL1)) return proto;
  const cfg=buildControlFlowGraph(proto),blocks=cfg.blocks;
  const edits=new Map<number,number>();
  for(const latch of blocks) {
    const step=latch.instructions.at(-1);
    if(latch.unreachable||step?.opcode!==Opcode.FORNLOOP||latch.branch===undefined) continue;
    const hot=blocks[latch.branch]!,b=readTypePacket(hot);
    if(!b||hot.predecessors.length!==2) continue;
    const gate=blocks[hot.predecessors.find(id=>id!==latch.id)??-1];
    const test=gate?.instructions[0];
    if(!gate||gate.instructions.length!==1||gate.predecessors.length!==1||
      !test||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)) continue;
    const preheader=blocks[gate.predecessors[0]!]!;
    const prep=preheader.instructions.at(-1);
    if(prep?.opcode!==Opcode.FORNPREP||prep.a!==step.a||preheader.fallthrough!==gate.id||
      preheader.branch===undefined||preheader.branch===gate.id||preheader.branch===hot.id) continue;
    const cold=blocks[gate.successors.find(id=>id!==hot.id)??-1];
    if(!cold||cold.predecessors.length!==1||cold.predecessors[0]!==gate.id||
      hot.branch===undefined||cold.branch!==hot.branch||preheader.branch===cold.id) continue;
    const a=readTypePacket(cold);
    if(!a||!a.body.every((op,i)=>equal(op,b.body[i]!))||
      (a.test.rawWord&0xffff)!==(b.test.rawWord&0xffff)||a.test.aux!==b.test.aux) continue;
    const leftBlock=blocks[cold.fallthrough??-1],rightBlock=blocks[hot.fallthrough??-1];
    if(!leftBlock||!rightBlock) continue;
    if(leftBlock!==rightBlock) {
      const left=readRemainder(leftBlock),right=readRemainder(rightBlock);
      if(!left||!right||left.target!==right.target||!equal(left.op,right.op)) continue;
    }
    // A non-structural fast skip must not enter or straddle the
    // rewritten branch. The two copied packets' skips remain relative.
    if(ops.some(op=>isFastCall(op.opcode)&&op.jumpTarget!==undefined&&
      op.pc<test.pc&&op.jumpTarget>=test.pc)) continue;
    const offset=hot.startPc-test.pc-1;
    if(offset>=-32768&&offset<=32767) edits.set(test.pc,encodeAd(Opcode.JUMP,0,offset));
  }
  if(!edits.size) return proto;
  const code=Uint32Array.from(proto.code);
  for(const [pc,word] of edits) code[pc]=word;
  const originalPcs=new Map(ops.map(op=>[op.pc,op.originalPc??op.pc]));
  return {...proto,code,instructions:decodeCodeStream(code,proto.constants.length).map(op=>({...op,originalPc:originalPcs.get(op.pc)}))};
}
