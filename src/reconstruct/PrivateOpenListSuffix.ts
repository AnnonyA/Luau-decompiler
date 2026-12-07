import type {ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import type {DominatorTree} from "../cfg/Dominators.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,isFastCall,Opcode} from "../decode/Opcode.js";

export interface PrivateListEntry {
  join: number;
  arms: ReadonlyArray<{ predecessor: number; allocation: DecodedInstruction }>;
}

/** The earlier writes belong to one private array allocation. They can be
 * copied into a contiguous constructor without changing identity as observed
 * by the program, or dropping a write in the final open pack's suffix. */
export function provesPrivateOpenListSuffix(
  sink:DecodedInstruction,allocation:DecodedInstruction|undefined,tailIndex:number,
  cfg:ControlFlowGraph,dom:DominatorTree,entry?:PrivateListEntry,
):boolean {
  const reg=sink.a,start=sink.aux??1;
  if(sink.opcode!==Opcode.SETLIST||sink.c!==0||sink.b<=reg||start<=1||
    tailIndex<start||tailIndex>256)return false;
  const matches = (op: DecodedInstruction | undefined): op is DecodedInstruction =>
    op?.opcode === Opcode.NEWTABLE && op.a === reg && op.b === 0 && op.aux === tailIndex;
  const openings = new Map<number, number>();
  let from: number | undefined;
  if(entry) {
    const join = cfg.blocks[entry.join];
    const predecessors = join?.predecessors.filter(id => !cfg.blocks[id]!.unreachable);
    if(allocation || !join || join.unreachable || entry.arms.length !== 2 ||
       predecessors?.length !== entry.arms.length) return false;
    for(const arm of entry.arms) {
      const lane = cfg.blocks[arm.predecessor];
      if(!lane || lane.unreachable || !predecessors.includes(lane.id) || openings.has(lane.id) ||
         lane.successors.length !== 1 || lane.successors[0] !== join.id ||
         !matches(arm.allocation) || !lane.instructions.includes(arm.allocation)) return false;
      openings.set(lane.id, arm.allocation.pc);
    }
    from = join.id;
  } else {
    if(!matches(allocation)) return false;
    from = cfg.blockOfPc.get(allocation.pc);
    if (from === undefined) return false;
    openings.set(from, allocation.pc);
  }
  const to=cfg.blockOfPc.get(sink.pc);
  if(from===undefined||to===undefined||!dom.dominates(from,to)||
    (openings.get(to) ?? -1)>=sink.pc)return false;
  // Wide literals are filled in several bytecode packets, with argument
  // control flow between them. Scale verification work with the proven
  // prefix rather than treating a large constructor like a small one.
  // Every visited path still has to pass the same alias and effect checks.
  const blockBudget = Math.max(128, Math.min(512, start * 4));
  const instructionBudget = Math.max(640, Math.min(4096, start * 24));
  const active=new Set<number>(),complete=new Set<number>();
  let count=0,writes=0;
  function check(id:number):boolean {
    if(complete.has(id))return true;
    const block=cfg.blocks[id];
    const opening = openings.get(id);
    if(!block||block.unreachable||active.has(id)||active.size+complete.size>=blockBudget||
       (opening===undefined&&!dom.dominates(from!,id)))return false;
    active.add(id);
    for(const op of block.instructions){
      if(opening!==undefined&&op.pc<=opening)continue;
      if(id===to&&op.pc>=sink.pc)break;
      if(++count>instructionBudget||isFastCall(op.opcode)||op.opcode===Opcode.NATIVECALL||op.opcode===Opcode.BREAK||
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
    if(opening===undefined) {
      const preds=block.predecessors.filter(pred=>!cfg.blocks[pred]!.unreachable);
      if(!preds.length||!preds.every(check))return false;
    }
    active.delete(id);complete.add(id);return true;
  }
  return check(to)&&complete.has(from)&&writes>0&&[...openings.keys()].every(id=>complete.has(id));
}
