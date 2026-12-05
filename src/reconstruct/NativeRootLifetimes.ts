import {analyzeBindings} from "../analysis/Bindings.js";
import {block, type Chunk, type Statement} from "../ast/Ast.js";
import {isStatement} from "../ast/AstWalk.js";
import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeLiveness} from "../dataflow/Liveness.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** Recover independent authored top-level lifetimes. A simultaneous native
 * debug cut and complete physical register reset corroborate each interval;
 * a source boundary is admitted only at the identical terminal call. */
export function recoverNativeRootLifetimes(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const p = raw.prototypes[raw.mainProtoId], n = normalized.prototypes[normalized.mainProtoId];
  const body = ast.body, statements = body.statements;
  if (!p || !n || p.locals.length > 512 || p.instructions.length > 4096 ||
      statements.length > 384) return ast;
  const rawResetOnly = p.locals.length===0 && p.lineInfo!==undefined && p.maxStackSize>=20;
  // Small authored blocks are recoverable when native locals mark their
  // endpoint. Without local metadata, retain the larger multi-cut heuristic.
  if (rawResetOnly ? statements.length<32 : statements.length<4 || p.locals.length<2) return ast;
  const calls = new Map<number,number[]>();
  const nativeByNormalized = new Map(n.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for (const [index,s] of statements.entries()) {
    if (s.kind !== "expression-stmt" ||
        (s.expression.kind !== "call" && s.expression.kind !== "method-call")) continue;
    const e = s.expression.evaluation;
    if (e?.ownerProtoId !== p.id) continue;
    const pc = nativeByNormalized.get(e.pc);
    if (pc !== undefined) calls.set(pc,[...(calls.get(pc)??[]),index]);
  }
  const activeCuts = new Map<number,number>();
  for (const l of p.locals) if (l.endPc > l.startPc)
    activeCuts.set(l.endPc, (activeCuts.get(l.endPc)??0)+1);
  // Debug level 1 retains instruction lines but not the local ranges. A
  // fresh native closure starting again at register zero can corroborate
  // a boundary in a large chunk, with the same exact live-set and lexical
  // closure checks below. Decline fully stripped or weak two-cut shapes.
  if (rawResetOnly) for (const i of p.instructions) {
    if (i.a!==0) continue;
    const ref = i.opcode===Opcode.DUPCLOSURE ? p.constants[i.d] : undefined;
    // A cached closure is also a complete refresh of zero, but use it
    // only if its actual prototype has no reference or value captures.
    if (i.opcode===Opcode.NEWCLOSURE || ref?.kind==="closure" &&
        raw.prototypes[ref.protoId]?.numUpvalues===0)
      activeCuts.set(i.pc,5);
  }
  const cutIndices = new Map(p.instructions.map((i,index)=>[i.pc,index]));
  const rawCandidates = [...activeCuts].flatMap(([pc,count])=>{
    const at = cutIndices.get(pc), entry = at === undefined ? undefined : p.instructions[at];
    if (count < (rawResetOnly ? 5 : 1) || at === undefined || !entry?.defs.includes(0) ||
        p.locals.some(l=>l.startPc<pc && l.endPc>pc) ||
        p.instructions.some(i=>i.jumpTarget!==undefined && (i.pc<pc)!==(i.jumpTarget<pc))) return [];
    let before=at-1;
    while (before>=0 && (p.instructions[before]!.opcode===Opcode.NOP ||
      p.instructions[before]!.opcode===Opcode.CLOSEUPVALS)) before--;
    const terminal=p.instructions[before];
    if (!terminal?.call || terminal.call.resultCount!==0) return [];
    const anchors = calls.get(terminal.pc);
    return anchors?.length===1 && anchors[0]!<statements.length-1 ? [{pc,index:anchors[0]!}] : [];
  }).sort((a,b)=>a.pc-b.pc);
  const minimum=rawResetOnly?3:2;
  if (rawCandidates.length < minimum || rawCandidates.length>(rawResetOnly?8:24)) return ast;

  const cfg = buildControlFlowGraph(p), live = computeLiveness(cfg);
  // A capped liveness computation may stop short of its fixed point.
  // Require a sound over-approximation before trusting an empty live set.
  for (const b of cfg.blocks) {
    if (b.unreachable) continue;
    const out=live.liveOut[b.id]!, input=live.liveIn[b.id]!;
    if (b.successors.some(id=>!cfg.blocks[id]!.unreachable &&
        [...live.liveIn[id]!].some(slot=>!out.has(slot)))) return ast;
    const before = new Set(out);
    for (let i=b.instructions.length-1;i>=0;i--) {
      const op=b.instructions[i]!;
      for (const def of op.defs) before.delete(def);
      for (const use of op.uses) before.add(use);
    }
    if ([...before].some(slot=>!input.has(slot))) return ast;
  }
  // A register value can be dead while an open closure still observes
  // future writes from that physical slot. Treat all arriving REF cells
  // as live until a native CLOSE detaches them on every path.
  const incoming=cfg.blocks.map(()=>new Set<number>());
  const transfer=(cells:Set<number>,i:DecodedInstruction)=>{
    if(i.opcode===Opcode.CLOSEUPVALS){
      for(const slot of cells)if(slot>=i.a)cells.delete(slot);
    } else if(i.capture?.type===CaptureType.REF)cells.add(i.capture.source);
  };
  const queue=cfg.blocks.filter(b=>!b.unreachable).map(b=>b.id), scheduled=new Set(queue);
  let cursor=0;
  while(cursor<queue.length){
    if(cursor>=12000)return ast;
    const id=queue[cursor++]!;scheduled.delete(id);
    const b=cfg.blocks[id]!, cells=new Set(incoming[id]);
    for(const i of b.instructions)transfer(cells,i);
    for(const succ of b.successors){
      const live=incoming[succ]!;let changed=false;
      for(const slot of cells)if(!live.has(slot)){live.add(slot);changed=true;}
      if(changed&&!scheduled.has(succ)){scheduled.add(succ);queue.push(succ);}
    }
  }
  const endpoints = rawCandidates.filter(({pc})=>{
    const region = cfg.blocks[cfg.blockOfPc.get(pc)??-1];
    if (!region || region.unreachable) return false;
    const cells=new Set(incoming[region.id]);
    for(const i of region.instructions){
      if(i.pc>=pc)break;
      transfer(cells,i);
    }
    if(cells.size)return false;
    const slots = new Set(live.liveOut[region.id]);
    for (const i of [...region.instructions].reverse()) {
      if (i.pc<pc) break;
      for (const def of i.defs) slots.delete(def);
      for (const use of i.uses) slots.add(use);
    }
    return slots.size===0;
  });
  if (endpoints.length < minimum || endpoints.some((point,i)=>i>0 && point.index<=endpoints[i-1]!.index)) return ast;
  const {bindings} = analyzeBindings(body);
  const positions=new Map<object,number>(), pending:Array<[unknown,number]>=statements.map((s,i)=>[s,i]);
  let budget=30_000;
  while(pending.length){
    const [node,index]=pending.pop()!;
    if(!node||typeof node!=="object")continue;
    if(--budget<0)return ast;
    const prior = positions.get(node);
    if (prior !== undefined && prior !== index && "kind" in node && isStatement(node as Statement)) return ast;
    positions.set(node,index);
    for(const child of Object.values(node))pending.push([child,index]);
  }

  const groups: Array<{start:number;end:number}> = [];
  let start=0;
  for (const {index:end,pc} of endpoints) {
    const owners=bindings.filter(b=>b.scope===body &&
      (positions.get(b.declaration)??-1)>=start && (positions.get(b.declaration)??-1)<=end);
    // For a small region ask for a local spelling whose exact native
    // lifetime ends at the cut. A register reset alone does not certify it.
    const nativeOwner = !rawResetOnly && owners.some(owner => p.locals.some(local =>
      local.endPc === pc && local.endPc > local.startPc && local.name === owner.name &&
      (owner.declaration.kind !== "local" || !owner.declaration.definition ||
        owner.declaration.definition.register === local.register)));
    const minimumOwners = nativeOwner ? 1 : 3;
    if(owners.length<minimumOwners || owners.some(b=>[...b.reads,...b.writes].some(ref=>{
      const use=positions.get(ref.statement);
      return use===undefined || use<start || use>end;
    }))) {
      // A short native reset can belong inside a larger source scope.
      // Keep its statements in the same candidate interval and try a
      // later *fully proven* cut, never skip over the interval itself.
      if(rawResetOnly)continue;
      break;
    }
    groups.push({start,end});
    start=end+1;
  }
  if(groups.length<minimum)return ast;
  const narrowed: Statement[] = groups.map(({start,end})=>({kind:"do",body:block(statements.slice(start,end+1))}));
  return {...ast,body:{...body,statements:[...narrowed,...statements.slice(start)]}};
}
