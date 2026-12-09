import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAbc, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** A duplicated pretest may split a loop into several physical entries.
 * Prove equivalent ordered effects and edges before sharing its existing
 * cyclic header. The test still executes once with the original operands. */
export function shareLoopPretests(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 4096) return proto;
  const sets = new Map<string, DecodedInstruction[]>();
  for (const i of ops) {
    if (i.opcode !== Opcode.JUMPIFNOTLE || i.jumpTarget === undefined) continue;
    const key = [i.a, i.aux, i.jumpTarget].join(":");
    const group = sets.get(key);
    if (group) group.push(i);
    else sets.set(key, [i]);
  }
  if (![...sets.values()].some(g => g.length === 3)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const at = new Map(ops.map(op => [op.pc,op]));
  const pinned = new Set<number>();
  const entries = new Set(ops.flatMap(i => i.jumpTarget === undefined ? [] : [i.jumpTarget]));
  for (const op of ops) if (op.jumpTarget !== undefined &&
      (isFastCall(op.opcode) || op.opcode === Opcode.LOADB || op.opcode === Opcode.FINCONSTRUCT))
    for (let pc=op.pc;pc<=op.jumpTarget;pc++) pinned.add(pc);

  const after = (i:DecodedInstruction) => i.pc + i.width;
  const follow = (pc:number): DecodedInstruction | undefined => {
    for (let n=0;n<8;n++) {
      const i=at.get(pc);
      if (!i || pinned.has(pc)) return;
      if (i.opcode===Opcode.JUMP && i.jumpTarget!==undefined) pc=i.jumpTarget;
      else if (i.opcode===Opcode.NOP) pc=after(i);
      else return i;
    }
  };

  for (const group of sets.values()) {
    if (group.length!==3 || group.some(i=>pinned.has(i.pc)||pinned.has(i.pc+1)||entries.has(i.pc+1))) continue;
    const owners=group.map(i=>cfg.blocks[cfg.blockOfPc.get(i.pc)??-1]);
    if (owners.some((b,n)=>!b||b.unreachable||b.instructions.length!==1||
        b.startPc!==group[n]!.pc||b.branch===undefined||b.fallthrough===undefined)) continue;
    const headers=new Set(owners.map(b=>b!.id)), exit=owners[0]!.branch!;
    if (headers.has(exit)) continue;
    const repeats=(n:number, allowNestedIterator = false):boolean=>{
      const home=owners[n]!, work=[home.fallthrough!], seen=new Set<number>();
      for (let k=0;k<work.length;k++) {
        const id=work[k]!;
        if (id===home.id) return true;
        if (id===exit||headers.has(id)||seen.has(id)) continue;
        if (seen.size>=96) return false;
        seen.add(id);
        const b=cfg.blocks[id]!;
        if (b.unreachable||(!allowNestedIterator&&b.instructions.some(i=>i.opcode===Opcode.FORNLOOP||
            i.opcode===Opcode.FORGLOOP||i.opcode===Opcode.FORNPREP))) continue;
        work.push(...b.successors);
      }
      return false;
    };
    const cyclic=group.map((_,n)=>n).filter(n=>repeats(n));
    const needsIteratorProof=cyclic.length!==1;
    const candidates=needsIteratorProof ? group.map((_,n)=>n).filter(n=>
      repeats(n,true) && owners[n]!.predecessors.some(id=>cfg.blocks[id]!.instructions.some(i=>
        i.opcode===Opcode.ADD && i.a===group[n]!.a && i.b===group[n]!.a &&
        i.c!==i.a && i.c!==group[n]!.aux))) : cyclic;
    if (candidates.length!==1) continue;
    const home=group[candidates[0]!]!;
    const peers=group.filter(i=>i!==home);
    const sameBody=(copy:DecodedInstruction):boolean=>{
      let fuel=28;
      const match=(a:number,b:number):boolean=>{
        if (--fuel<0) return false;
        const x=follow(a),y=follow(b);
        if (!x||!y) return false;
        if (x.pc===y.pc) return true;
        if (x.opcode!==y.opcode) return false;
        if (x.opcode===Opcode.MOVE)
          return x.rawWord===y.rawWord&&match(after(x),after(y));
        if ((x.opcode===Opcode.JUMPIF||x.opcode===Opcode.JUMPIFNOT)&&x.a===y.a&&
            x.jumpTarget!==undefined&&y.jumpTarget!==undefined)
          return match(x.jumpTarget,y.jumpTarget)&&match(after(x),after(y));
        return false;
      };
      return match(after(copy),after(home));
    };
    // Both lanes can compute the clipped remainder before entering a
    // shared block. Compare the actual ordered instructions, including
    // register writes, constants and any trailing cap load.
    const remainder = (entry:DecodedInstruction) => {
      const sub=follow(after(entry));
      if (!sub||sub.opcode!==Opcode.SUB||sub.b!==entry.aux||sub.c!==entry.a) return;
      const one=follow(after(sub));
      if (!one||one.opcode!==Opcode.LOADK||one.a===sub.a) return;
      const k=proto.constants[one.constantIndex??-1];
      if (k?.kind!=="number"||k.value!==1) return;
      const add=follow(after(one));
      if (!add||add.opcode!==Opcode.ADD||add.b!==sub.a||add.c!==one.a) return;
      const tail=follow(after(add));
      if (!tail) return;
      return {sub,one,add,tail};
    };
    const sameRemainder=(copy:DecodedInstruction):boolean=>{
      const a=remainder(copy), b=remainder(home);
      if (!a||!b||a.sub.rawWord!==b.sub.rawWord||a.one.rawWord!==b.one.rawWord||
          a.add.rawWord!==b.add.rawWord) return false;
      if (a.tail.pc===b.tail.pc) return true;
      if (a.tail.opcode!==Opcode.LOADK||b.tail.opcode!==Opcode.LOADK||
          a.tail.rawWord!==b.tail.rawWord) return false;
      const common=follow(after(a.tail));
      return common!==undefined&&common.pc===follow(after(b.tail))?.pc;
    };
    if (((needsIteratorProof||!peers.every(sameBody))&&!peers.every(sameRemainder))||
        peers.some(i=>Math.abs(home.pc-i.pc)>32767)) continue;
    const code=proto.code.slice();
    for (const copy of peers) {
      code[copy.pc]=encodeAd(Opcode.JUMP,0,home.pc-copy.pc-1);
      code[copy.pc+1]=encodeAbc(Opcode.NOP,0,0,0);
    }
    const source=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions) i.originalPc=source.get(i.pc);
    return {...proto,code,instructions};
  }
  return proto;
}
