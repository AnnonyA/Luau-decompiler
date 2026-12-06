import type {ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import type {DominatorTree} from "../cfg/Dominators.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,isFastCall,Opcode} from "../decode/Opcode.js";

/** The earlier writes belong to one private array allocation. They can be
 * copied into a contiguous constructor without changing identity as observed
 * by the program, or dropping a write in the final open pack's suffix. */
export function provesPrivateOpenListSuffix(
  sink:DecodedInstruction,allocation:DecodedInstruction|undefined,tailIndex:number,
  cfg:ControlFlowGraph,dom:DominatorTree,
):boolean {
  const reg=sink.a,start=sink.aux??1;
  if(sink.opcode!==Opcode.SETLIST||sink.c!==0||sink.b<=reg||start<=24||
    tailIndex<start||tailIndex>256||allocation?.opcode!==Opcode.NEWTABLE||
    allocation.a!==reg||allocation.b!==0||allocation.aux!==tailIndex)return false;
  const from=cfg.blockOfPc.get(allocation.pc),to=cfg.blockOfPc.get(sink.pc);
  if(from===undefined||to===undefined||!dom.dominates(from,to)||
    from===to&&allocation.pc>=sink.pc)return false;
  const active=new Set<number>(),complete=new Set<number>();
  let count=0,writes=0;
  function check(id:number):boolean {
    if(complete.has(id))return true;
    const block=cfg.blocks[id];
    if(!block||block.unreachable||active.has(id)||active.size+complete.size>=128||!dom.dominates(from!,id))return false;
    active.add(id);
    for(const op of block.instructions){
      if(id===from&&op.pc<=allocation!.pc)continue;
      if(id===to&&op.pc>=sink.pc)break;
      if(++count>640||isFastCall(op.opcode)||op.opcode===Opcode.NATIVECALL||op.opcode===Opcode.BREAK||
        op.opcode===Opcode.CLOSEUPVALS&&op.a<=reg||
        op.capture&&op.capture.type!==CaptureType.UPVAL&&op.capture.source===reg)return false;
      if(op.opcode===Opcode.SETLIST&&op.a===reg&&op.b>reg&&op.c>1&&
        (op.aux??1)>=1&&(op.aux??1)+op.c-2<start){writes++;continue;}
      if(op.uses.includes(reg)||op.defs.includes(reg)||
        op.call?.argumentCount==="multret"&&op.a<reg||
        op.call?.resultCount==="multret"&&op.a<=reg||
        op.opcode===Opcode.GETVARARGS&&op.b===0&&op.a<=reg||
        op.opcode===Opcode.SETLIST&&op.c===0&&op.b<=reg)return false;
    }
    if(id!==from) {
      const preds=block.predecessors.filter(pred=>!cfg.blocks[pred]!.unreachable);
      if(!preds.length||!preds.every(check))return false;
    }
    active.delete(id);complete.add(id);return true;
  }
  return check(to)&&complete.has(from)&&writes>0;
}
