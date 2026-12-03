import {analyzeBindings} from "../analysis/Bindings.js";
import {block, type Chunk, type Statement} from "../ast/Ast.js";
import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeLiveness} from "../dataflow/Liveness.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

/** Recover independent authored top-level lifetimes. A simultaneous native
 * debug cut and complete physical register reset corroborate each interval;
 * a source boundary is admitted only at the identical terminal call. */
export function recoverNativeRootLifetimes(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const p = raw.prototypes[raw.mainProtoId], n = normalized.prototypes[normalized.mainProtoId];
  const body = ast.body, statements = body.statements;
  if (!p || !n || p.locals.length < 24 || p.locals.length > 512 || p.instructions.length > 4096 ||
      statements.length < 32 || statements.length > 384) return ast;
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
  const cutIndices = new Map(p.instructions.map((i,index)=>[i.pc,index]));
  const rawCandidates = [...activeCuts].flatMap(([pc,count])=>{
    const at = cutIndices.get(pc), entry = at === undefined ? undefined : p.instructions[at];
    if (count < 5 || at === undefined || !entry?.defs.includes(0) ||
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
  if (rawCandidates.length < 2 || rawCandidates.length>8) return ast;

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
  const endpoints = rawCandidates.filter(({pc})=>{
    const region = cfg.blocks[cfg.blockOfPc.get(pc)??-1];
    if (!region || region.unreachable) return false;
    const slots = new Set(live.liveOut[region.id]);
    for (const i of [...region.instructions].reverse()) {
      if (i.pc<pc) break;
      for (const def of i.defs) slots.delete(def);
      for (const use of i.uses) slots.add(use);
    }
    return slots.size===0;
  });
  if (endpoints.length < 2 || endpoints.some((point,i)=>i>0 && point.index<=endpoints[i-1]!.index)) return ast;
  const {bindings} = analyzeBindings(body);
  const positions=new Map<object,number>(), pending:Array<[unknown,number]>=statements.map((s,i)=>[s,i]);
  let budget=30_000;
  while(pending.length){
    const [node,index]=pending.pop()!;
    if(!node||typeof node!=="object")continue;
    if(--budget<0)return ast;
    positions.set(node,index);
    for(const child of Object.values(node))pending.push([child,index]);
  }

  const groups: Array<{start:number;end:number}> = [];
  let start=0;
  for (const {index:end} of endpoints) {
    const owners=bindings.filter(b=>b.scope===body &&
      (positions.get(b.declaration)??-1)>=start && (positions.get(b.declaration)??-1)<=end);
    if(owners.length<3 || owners.some(b=>[...b.reads,...b.writes].some(ref=>{
      const use=positions.get(ref.statement);
      return use===undefined || use<start || use>end;
    }))) break;
    groups.push({start,end});
    start=end+1;
  }
  if(groups.length<2)return ast;
  const narrowed: Statement[] = groups.map(({start,end})=>({kind:"do",body:block(statements.slice(start,end+1))}));
  return {...ast,body:{...body,statements:[...narrowed,...statements.slice(start)]}};
}
