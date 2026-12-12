import type {ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import type {DominatorTree} from "../cfg/Dominators.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,isFastCall,Opcode} from "../decode/Opcode.js";

/** The earlier writes belong to one private array allocation. They can be
 * copied into a contiguous constructor without changing identity as observed
 * by the program, or dropping a write in the final open pack's suffix. */
export interface JoinedListAllocation {
  join: number;
  entries: readonly DecodedInstruction[];
}

export function provesPrivateOpenListSuffix(
  sink:DecodedInstruction,allocation:DecodedInstruction|undefined,tailIndex:number,
  cfg:ControlFlowGraph,dom:DominatorTree,joined?:JoinedListAllocation,
):boolean {
  const reg=sink.a,start=sink.aux??1;
  const matches = (op: DecodedInstruction | undefined): op is DecodedInstruction =>
    op?.opcode === Opcode.NEWTABLE && op.a === reg && op.b === 0 && op.aux === tailIndex;
  if(sink.opcode!==Opcode.SETLIST||sink.c!==0||sink.b<=reg||start<1||
    tailIndex<start||tailIndex>256)return false;
  // A first open fill of a uniquely allocated empty table is the
  // zero-prefix case. Keep joined allocations on the existing prefix proof.
  if(start===1 && !allocation)return false;
  const openings = new Map<number, number>();
  let from: number | undefined;
  if (joined && !allocation) {
    const join = cfg.blocks[joined.join];
    const predecessors = join?.predecessors.filter(id => !cfg.blocks[id]!.unreachable);
    if (predecessors?.length !== 2 || joined.entries.length !== 2) return false;
    from = joined.join;
    for (const op of joined.entries) {
      const id = cfg.blockOfPc.get(op.pc), block = id === undefined ? undefined : cfg.blocks[id];
      if (!matches(op) || !block || !predecessors.includes(block.id) || openings.has(block.id) ||
          block.successors.length !== 1 || block.successors[0] !== from) return false;
      openings.set(block.id, op.pc);
    }
  } else {
    if (!matches(allocation)) return false;
    from = cfg.blockOfPc.get(allocation.pc);
    if (from === undefined) return false;
    openings.set(from, allocation.pc);
  }
  const to=cfg.blockOfPc.get(sink.pc);
  if(to===undefined||!dom.dominates(from,to)||(openings.get(to) ?? -1)>=sink.pc)return false;
  const writesPrefix = (op: DecodedInstruction) =>
    op.opcode===Opcode.SETLIST && op.a===reg && op.b>reg && op.c>1 &&
    (op.aux??1)>=1 && (op.aux??1)+op.c-2<start;

  const blockBudget=Math.max(128,Math.min(512,start*4));
  let count=0,writes=0;
  function proveRange(entry: number, roots: ReadonlyMap<number, number>, end: number, endPc: number): boolean {
    const active=new Set<number>(),complete=new Set<number>();
    function check(id:number):boolean {
      if(complete.has(id))return true;
      const block=cfg.blocks[id];
      const opening=roots.get(id);
      if(!block||block.unreachable||active.has(id)||active.size+complete.size>=blockBudget||
        opening===undefined&&!dom.dominates(entry,id))return false;
      active.add(id);
      let copies = 0;
      for(const op of block.instructions){
        if(opening!==undefined&&op.pc<=opening)continue;
        if(id===end&&op.pc>=endPc)break;
        // A terminal plain jump is represented by the CFG predecessor edge
        // that this proof checks below. Don't charge it a second time as a
        // register operation. The per-segment block bound still applies;
        // polling jumps and any instruction with operands stay in the scan.
        if(op===block.instructions.at(-1)&&op.opcode===Opcode.JUMP&&
          op.uses.length===0&&op.defs.length===0&&block.successors.length===1&&
          cfg.blocks[block.successors[0]!]!.startPc===op.jumpTarget)continue;
        // A register copy has exactly one source and one destination. Prove
        // disjoint copies directly while checking the block, up to one frame
        // per block. Longer runs still spend the shared instruction budget.
        // A copy out of the table exposes it, and a copy into it replaces it.
        if (op.opcode === Opcode.MOVE && copies < cfg.prototype.maxStackSize) {
          if (op.a === reg || op.b === reg) return false;
          copies++;
          continue;
        }
        if(++count>640||isFastCall(op.opcode)||op.opcode===Opcode.NATIVECALL||op.opcode===Opcode.BREAK||
          op.opcode===Opcode.CLOSEUPVALS&&op.a<=reg||
          op.capture&&op.capture.type!==CaptureType.UPVAL&&op.capture.source===reg)return false;
        if(writesPrefix(op)){writes++;continue;}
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
    return check(end)&&complete.has(entry)&&[...roots.keys()].every(id=>complete.has(id));
  }

  // Fixed packets on the dominator chain are checkpoints: each segment
  // still has to prove all its paths private, and the instruction budget
  // is shared across segments. This avoids examining a long series of
  // unrelated initializer diamonds as a single recursive region.
  const chain: number[] = [];
  let cursor = to;
  while (cursor !== from) {
    if (chain.length >= 640) return false;
    chain.push(cursor);
    const parent = dom.idom[cursor];
    if (parent === undefined || parent < 0 || parent === cursor) return false;
    cursor = parent;
  }
  chain.push(from);
  let entry = from, roots = openings;
  for (const id of chain.reverse()) {
    for (const packet of cfg.blocks[id]!.instructions) {
      if (packet.pc <= (openings.get(id) ?? -1) || id === to && packet.pc >= sink.pc) continue;
      if (!writesPrefix(packet)) continue;
      if (!proveRange(entry, roots, id, packet.pc) || ++count > 640) return false;
      writes++;
      entry = id;
      roots = new Map([[id, packet.pc]]);
    }
  }
  return proveRange(entry, roots, to, sink.pc)&&(start===1||writes>0);
}
