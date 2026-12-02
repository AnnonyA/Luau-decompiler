import {effectOf} from "../analysis/SideEffects.js";
import type {BasicBlock} from "../cfg/ControlFlowGraph.js";
import type {Liveness} from "../dataflow/Liveness.js";
import {Opcode} from "../decode/Opcode.js";
import type {FunctionIr} from "./Reconstructor.js";

const comparisons = new Set([
  Opcode.JUMPIF, Opcode.JUMPIFNOT, Opcode.JUMPIFEQ, Opcode.JUMPIFLE, Opcode.JUMPIFLT,
  Opcode.JUMPIFNOTEQ, Opcode.JUMPIFNOTLE, Opcode.JUMPIFNOTLT,
  Opcode.JUMPXEQKNIL, Opcode.JUMPXEQKB, Opcode.JUMPXEQKN, Opcode.JUMPXEQKS,
]);
const expressionInstructions = new Set([
  Opcode.NOP, Opcode.LOADNIL, Opcode.LOADB, Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX,
  Opcode.MOVE, Opcode.GETUPVAL, Opcode.GETGLOBAL, Opcode.GETIMPORT,
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN,
  Opcode.NOT, Opcode.MINUS, Opcode.LENGTH, Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.DIV,
  Opcode.MOD, Opcode.POW, Opcode.IDIV, Opcode.ADDK, Opcode.SUBK, Opcode.MULK, Opcode.DIVK,
  Opcode.MODK, Opcode.POWK, Opcode.IDIVK, Opcode.SUBRK, Opcode.DIVRK,
  Opcode.AND, Opcode.OR, Opcode.ANDK, Opcode.ORK, Opcode.CONCAT,
]);
const stateBoundaries = new Set([
  Opcode.CAPTURE, Opcode.CLOSEUPVALS, Opcode.NEWCLOSURE, Opcode.DUPCLOSURE, Opcode.SETUPVAL,
  Opcode.GETVARARGS, Opcode.PREPVARARGS, Opcode.FORNPREP, Opcode.FORNLOOP, Opcode.FORGPREP,
  Opcode.FORGPREP_INEXT, Opcode.FORGPREP_NEXT, Opcode.FORGLOOP, Opcode.JUMPBACK,
]);

/** One arm enters the same original body block as a second conditional arm.
 * The latter's other edge is the existing follow, so an OR test can select
 * that single body without duplicating it or moving its work. */
export function sharedGuardShape(
  ir: FunctionIr, basic: BasicBlock, follow: number, liveness: Liveness,
): {guard: BasicBlock; body: BasicBlock} | undefined {
  if (basic.successors.length !== 2 || !ir.cfg.blocks[follow]) return undefined;
  for (const guardId of basic.successors) {
    const bodyId = basic.successors.find(id => id !== guardId)!;
    if (new Set([basic.id, guardId, bodyId, follow]).size !== 4) continue;
    const guard = ir.cfg.blocks[guardId]!, body = ir.cfg.blocks[bodyId]!;
    const last = guard.instructions.at(-1);
    if (!last || !comparisons.has(last.opcode) || guard.successors.length !== 2 ||
        !guard.successors.includes(bodyId) || !guard.successors.includes(follow) ||
        body.successors.length !== 1 || body.successors[0] !== follow) continue;
    if ([guard, body].some(block => block.unreachable || !ir.dominators.dominates(basic.id, block.id) ||
        ir.loops.some(loop => loop.header === block.id) || (ir.ssa.phis.get(block.id)?.length ?? 0) > 0)) continue;
    if (guard.predecessors.some(id => !ir.cfg.blocks[id]?.unreachable && id !== basic.id) ||
        body.predecessors.some(id => !ir.cfg.blocks[id]?.unreachable && id !== basic.id && id !== guardId)) continue;
    if (guard.instructions.length > 32 || body.instructions.length > 256 ||
        guard.instructions.slice(0, -1).some(insn => !expressionInstructions.has(insn.opcode))) continue;
    const followPhis = new Set((ir.ssa.phis.get(follow) ?? []).map(phi => phi.register));
    if (guard.instructions.some(insn => insn.defs.some(register => liveness.liveOut[guardId]?.has(register))) ||
        [...guard.instructions, ...body.instructions].some(insn =>
          insn.defs.some(register => followPhis.has(register)))) continue;
    if (body.instructions.some(insn => stateBoundaries.has(insn.opcode) || effectOf(insn) === "unknown" ||
        ((insn.opcode === Opcode.CALL || insn.opcode === Opcode.CALLFB) && (insn.b === 0 || insn.c === 0)))) continue;
    return {guard, body};
  }
  return undefined;
}

export interface GuardSpine {
  body: BasicBlock;
  nodes: {block:BasicBlock; trueEdge:number; op?:"and"|"or"}[];
}

/** A forward decision spine selecting just one bytecode body or its
 * continuation. Each step owns its prelude and has one known endpoint.
 * No predicate or branch effect is duplicated or speculatively evaluated. */
export function sourceGuardSpine(
  ir:FunctionIr,root:BasicBlock,follow:number,live:Liveness,
):GuardSpine|undefined{
  if(root.successors.length!==2||!ir.cfg.blocks[follow]||follow<=root.id)return;
  const cfg=ir.cfg, loopHeaders=new Set(ir.loops.flatMap(loop=>[loop.header,loop.latch]));
  const loopRegion=ir.loops.filter(loop=>loop.blocks.includes(root.id));
  const inSameLoop=(id:number)=>!loopHeaders.has(id)&&
    ir.loops.every(loop=>loop.blocks.includes(id)===loopRegion.includes(loop));
  const frontier=[...root.successors],visited=new Set<number>(), candidates:number[]=[];
  while(frontier.length&&visited.size<24){
    const id=frontier.pop()!;
    if(id<=root.id||id===follow||visited.has(id))continue;
    visited.add(id);
    const node=cfg.blocks[id];
    if(!node||node.unreachable||!inSameLoop(id)||!ir.dominators.dominates(root.id,id))continue;
    if(node.successors.length===1&&node.successors[0]===follow)candidates.push(id);
    else if(node.successors.length===2)frontier.push(...node.successors);
  }
  const followPhis=new Set((ir.ssa.phis.get(follow)??[]).map(phi=>phi.register));
  const reachablePreds=(b:BasicBlock)=>b.predecessors.filter(id=>!cfg.blocks[id]?.unreachable);
  for(const id of candidates){
    const body=cfg.blocks[id]!;
    if(body.instructions.length>256||(ir.ssa.phis.get(id)?.length??0)>0||
       body.instructions.some(i=>stateBoundaries.has(i.opcode)||effectOf(i)==="unknown"||
         ((i.opcode===Opcode.CALL||i.opcode===Opcode.CALLFB)&&(i.b===0||i.c===0))))continue;
    const nodes:GuardSpine["nodes"]=[],seen=new Set<number>();
    let next=root, done=false;
    while(nodes.length<10){
      const guard=next, last=guard.instructions.at(-1);
      const endpoints=guard.successors.filter(next=>next===follow||next===id);
      if(!last||seen.has(guard.id)||!comparisons.has(last.opcode)||guard.successors.length!==2||
         !endpoints.length||guard.id>=follow||
         (guard!==root&&(!inSameLoop(guard.id)||guard.instructions.length>32||
           (ir.ssa.phis.get(guard.id)?.length??0)>0||
           !ir.dominators.dominates(root.id,guard.id)||
           reachablePreds(guard).some(pred=>pred!==nodes.at(-1)!.block.id)||
           guard.instructions.slice(0,-1).some(i=>!expressionInstructions.has(i.opcode))||
           guard.instructions.some(i=>i.defs.some(r=>followPhis.has(r)||live.liveOut[guard.id]?.has(r))))))break;
      seen.add(guard.id);
      if(endpoints.length===2){
        if(endpoints.includes(follow)&&endpoints.includes(id)){
          nodes.push({block:guard,trueEdge:id});
          done=true;
        }
        break;
      }
      const terminal=endpoints[0]!, other=guard.successors.find(n=>n!==terminal)!;
      nodes.push({block:guard,trueEdge:terminal===id?id:other,op:terminal===id?"or":"and"});
      if(other<=guard.id||!cfg.blocks[other]||cfg.blocks[other]!.unreachable)break;
      next=cfg.blocks[other]!;
    }
    if(!done || nodes.length < 2 || !reachablePreds(body).every(pred => seen.has(pred))) continue;
    // The body may supply a join phi when every folded guard is a bare
    // branch. All bypass edges carry the root environment unchanged, and
    // ordinary body emission still performs the writes on the taken edge.
    const writesJoin = body.instructions.some(i => i.defs.some(r => followPhis.has(r)));
    if (writesJoin && nodes.slice(1).some(({block}) => block.instructions.length !== 1)) continue;
    return {body,nodes};
  }
}

/** One selected guard destination is nonempty, not merely the outer
 * follow. Preserve it as one alternate instead of expanding the same
 * nested else at every short-circuit edge. */
export function sourceGuardPair(
  ir:FunctionIr,root:BasicBlock,follow:number,live:Liveness,
):(GuardSpine & {alternate:BasicBlock})|undefined{
  if(root.successors.length!==2||follow<=root.id)return;
  const cfg=ir.cfg;
  const scope=ir.loops.filter(loop=>loop.blocks.includes(root.id));
  const isInterior=(id:number)=>id>root.id&&id<follow&&!cfg.blocks[id]?.unreachable&&
    ir.dominators.dominates(root.id,id)&&
    ir.loops.every(loop=>loop.blocks.includes(id)===scope.includes(loop)&&loop.header!==id&&loop.latch!==id);
  const preds=(id:number)=>cfg.blocks[id]!.predecessors.filter(p=>!cfg.blocks[p]?.unreachable);
  if(!root.successors.some(id=>isInterior(id)&&comparisons.has(cfg.blocks[id]!.instructions.at(-1)?.opcode??Opcode.NOP)))return;
  const reachable:number[]=[], seen=new Set<number>(), work=[...root.successors];
  while(work.length&&reachable.length<16){
    const id=work.pop()!;
    if(!isInterior(id)||seen.has(id))continue;
    seen.add(id);reachable.push(id);
    const b=cfg.blocks[id]!;
    if(b.successors.length===2&&comparisons.has(b.instructions.at(-1)?.opcode??Opcode.NOP))work.push(...b.successors);
  }
  if(reachable.length<4)return;
  const followPhi=new Set((ir.ssa.phis.get(follow)??[]).map(phi=>phi.register));
  let best:(GuardSpine & {alternate:BasicBlock})|undefined;
  for(const positive of reachable){
    const body=cfg.blocks[positive]!;
    if(body.successors.length!==1||body.successors[0]!==follow||body.instructions.length>256||
       (ir.ssa.phis.get(positive)?.length??0)>0||body.instructions.some(i=>stateBoundaries.has(i.opcode)||
         effectOf(i)==="unknown"||i.defs.some(r=>followPhi.has(r))))continue;
    for(const negative of reachable){
      const alternate=cfg.blocks[negative]!;
      if(negative===positive||(ir.ssa.phis.get(negative)?.length??0)>0||positive>=follow||negative>=follow)continue;
      let b=root;
      const nodes:GuardSpine["nodes"]=[], chain=new Set<number>();
      let done=false;
      while(nodes.length<10){
        if(chain.has(b.id)||b.successors.length!==2||
           !comparisons.has(b.instructions.at(-1)?.opcode??Opcode.NOP))break;
        if(b!==root&&(!isInterior(b.id)||(ir.ssa.phis.get(b.id)?.length??0)>0||
           b.instructions.length>32||preds(b.id).some(p=>p!==nodes.at(-1)!.block.id)||
           b.instructions.slice(0,-1).some(i=>!expressionInstructions.has(i.opcode))||
           b.instructions.some(i=>i.defs.some(r=>followPhi.has(r)||live.liveOut[b.id]?.has(r)))))break;
        const stop=b.successors.filter(id=>id===positive||id===negative);
        if(stop.length===0)break;
        chain.add(b.id);
        if(stop.length===2){
          nodes.push({block:b,trueEdge:positive});done=true;break;
        }
        const end=stop[0]!,rest=b.successors.find(id=>id!==end)!;
        if(rest<=b.id||!isInterior(rest))break;
        nodes.push({block:b,trueEdge:end===positive?positive:rest,op:end===positive?"or":"and"});
        b=cfg.blocks[rest]!;
      }
      if(!done||nodes.length<3||nodes.length<=(best?.nodes.length??0)||
         !preds(positive).every(id=>chain.has(id))||!preds(negative).every(id=>chain.has(id)))continue;
      // Neither destination may re-enter the folded spine or its peer.
      // Bounding the search by the established outer follow leaves loops
      // and deeper terminal regions to normal reconstruction.
      const pending=[negative],checked=new Set<number>();
      let good=true;
      while(pending.length&&good){
        const id=pending.pop()!;
        if(id===follow||checked.has(id))continue;
        if(id===positive||chain.has(id)||!isInterior(id)||checked.size>=48){good=false;break;}
        checked.add(id);
        pending.push(...cfg.blocks[id]!.successors);
      }
      if(good)best={body,alternate,nodes};
    }
  }
  return best;
}
