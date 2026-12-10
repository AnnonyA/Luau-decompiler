import { shareCopiedNumericModuloEntry } from "./CopiedNumericModuloEntry.js";
import { shareDuplicatedBoundWhileEntry } from "./DuplicatedBoundWhileEntry.js";
import { shareCopiedNumericCaptureEntry } from "./CopiedNumericCaptureEntry.js";
import { shareDirectOpenCallArms, shareIdenticalNumericFastPrelude, shareOpenProducerBeforeNamecall } from "./OpenCallContinuations.js";
import { shareCopiedOpenCompareTrip } from "./CopiedOpenCompareTrip.js";
import { joinIndexSnapshotTrip } from "./SnapshotTripSelector.js";
import { shareCopiedListTripEntry, sharePeeledTableTripEntry, shareCopiedSingletonTripEntry } from "./PeeledTableTripEntry.js";
import { retainProvenNumericSkip } from "./ZeroTripNumericEntry.js";
import { shareMirroredLengthLatch } from "./MirroredLengthLatch.js";
import { sharePeeledNumericTripEntry } from "./PeeledNumericTripEntry.js";
import { shareMirroredRefInitializer } from "./MirroredRefInitializer.js";
import { shareGuardedLiteralEntry } from "./GuardedLiteralEntry.js";
import { shareMirroredFixedCallGuard } from "./MirroredFixedCallGuard.js";
import { splitPrivatePolledCounterLatch } from "./PrivatePolledCounterLatch.js";
import { shareKnownNumericPretest } from "./KnownNumericPretest.js";
import { shareMirroredNilCounterEntry } from "./MirroredNilCounterEntries.js";
import { shareEquivalentCapturedRepeatEntry, shareEquivalentScalarLoopEntries, shareEquivalentGuardedConstructorEntry, shareEquivalentNumericRepeatGates, shareEquivalentLengthEntry } from "./EquivalentCapturedRepeatEntries.js";
import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { findCyclicComponents } from "../cfg/Cycles.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, encodeE, isFastCall, Opcode } from "./Opcode.js";
import { lineAt, type Prototype } from "./Prototype.js";

const guardTests = new Set([Opcode.JUMPIF, Opcode.JUMPIFNOT, Opcode.JUMPIFEQ, Opcode.JUMPIFNOTEQ,
  Opcode.JUMPIFLT, Opcode.JUMPIFLE, Opcode.JUMPIFNOTLT, Opcode.JUMPIFNOTLE,
  Opcode.JUMPXEQKN, Opcode.JUMPXEQKB, Opcode.JUMPXEQKS, Opcode.JUMPXEQKNIL]);
const guardSetup = new Set([Opcode.LOADN, Opcode.LOADK, Opcode.LOADKX, Opcode.LOADB, Opcode.LOADNIL, Opcode.MOVE, Opcode.NOP]);
const jumps = new Set([Opcode.JUMP, Opcode.JUMPX, Opcode.JUMPBACK]);

function jump(op: Opcode, from: number, to: number): number | undefined {
  const offset = to - from - 1;
  if (op === Opcode.JUMPX) return offset >= -0x800000 && offset < 0x800000 ? encodeE(op, offset) : undefined;
  return offset >= -0x8000 && offset < 0x8000 ? encodeAd(op, 0, offset) : undefined;
}

/** An external edge can enter the body directly while another must first run
 * its latch test. Split off just the initial test on the checked edge, so the
 * body dominates the remaining cycle. Effects in the body are never copied. */
export function splitLoopEntryGuards(proto: Prototype): Prototype {
  proto = sharePeeledTableTripEntry(proto);
  proto = shareCopiedListTripEntry(proto);
  proto = shareCopiedSingletonTripEntry(proto);
  proto = shareCopiedNumericCaptureEntry(proto);
  proto = shareCopiedNumericModuloEntry(proto);
  proto = retainProvenNumericSkip(proto);
  proto = shareMirroredLengthLatch(proto);
  proto = shareEquivalentLengthEntry(proto);
  proto = sharePeeledNumericTripEntry(proto);
  proto = shareEquivalentNumericRepeatGates(proto);
  proto = shareGuardedLiteralEntry(proto);
  proto = shareMirroredRefInitializer(proto);
  proto = shareEquivalentGuardedConstructorEntry(proto);
  proto = shareMirroredFixedCallGuard(proto);
  proto = shareKnownNumericPretest(proto);
  proto = splitPrivatePolledCounterLatch(proto);
  proto = shareMirroredNilCounterEntry(proto);
  proto = shareEquivalentCapturedRepeatEntry(proto);
  proto = shareEquivalentScalarLoopEntries(proto);
  return splitLoopEntryGuardsImpl(proto, true);
}

function splitLoopEntryGuardsImpl(proto:Prototype,checkMirrored:boolean):Prototype {
  if(checkMirrored)proto=joinKnownFirstWhilePacket(proto);
  if(checkMirrored)proto=shareDuplicatedBoundWhileEntry(proto);
  const insns = proto.instructions;
  if (proto.locals.length || proto.feedback.length ||
      !insns.some(i => i.jumpTarget !== undefined && i.jumpTarget <= i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const protectedPcs = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) protectedPcs.add(pc);
    }
  }
  const components=findCyclicComponents(cfg);
  if(checkMirrored){
    const guarded=joinMirroredRepeatEntry(proto,cfg,protectedPcs,components);
    const mirrored=guarded===proto?joinMirroredDirectRepeatEntry(proto,cfg,protectedPcs,components):guarded;
    // Rebuild the graph before the existing guard splitter so matching one
    // repeat does not suppress unrelated loop repairs in the same prototype.
    if(mirrored!==proto)return splitLoopEntryGuardsImpl(mirrored,false);
  }
  // In-place joins above keep all physical exit PCs. Only a rewrite
  // that appends code must reject a former fallthrough or end edge.
  if (insns.at(-1)?.opcode !== Opcode.RETURN ||
      insns.some(i => i.jumpTarget === proto.code.length)) return proto;
  let words: number[] | undefined;
  const origins: number[] = [];
  for (const component of components) {
    const inside = new Set(component);
    const entries = component.map(id => cfg.blocks[id]!).filter(b => b.id === cfg.entry ||
      b.predecessors.some(p => !cfg.blocks[p]!.unreachable && !inside.has(p)));
    if (entries.length !== 2) continue;
    for (const guard of entries) {
      const body = entries.find(b => b !== guard)!;
      const test = guard.instructions.at(-1)!;
      if (guard.id === cfg.entry || guard.fallthrough === undefined || guard.branch === undefined ||
          inside.has(guard.fallthrough) === inside.has(guard.branch) || !guardTests.has(test.opcode) ||
          guard.instructions.some(i => protectedPcs.has(i.pc)) ||
          !guard.instructions.slice(0, -1).every(i => guardSetup.has(i.opcode) && i.jumpTarget === undefined)) continue;
      const next = cfg.blocks[inside.has(guard.fallthrough) ? guard.fallthrough : guard.branch]!;
      // Some peeled whiles bypass a comparison whose initial numeric
      // outcome is statically true. Use the real header on both paths
      // only when the direct path already runs its exact setup/adapter.
      if (test.opcode === Opcode.JUMPIFNOTLT && inside.has(guard.fallthrough) && guard.instructions.length === 2 &&
          next !== body && next.instructions.length >= 2 &&
          next.instructions.at(-1)?.opcode === Opcode.JUMP && next.branch === body.id &&
          !next.instructions.some(i => protectedPcs.has(i.pc))) {
        const out = (b: typeof body) => b.predecessors
          .filter(id=>!inside.has(id)&&!cfg.blocks[id]!.unreachable);
        const headers = out(guard), bypasses = out(body);
        if(headers.length===1 && bypasses.length===1) {
          const chooser=cfg.blocks[headers[0]!]!, bypass=cfg.blocks[bypasses[0]!]!;
          const choose=chooser.instructions.at(-1), seed=chooser.instructions.at(-2);
          const limit=guard.instructions[0]!;
          const scalar=(i:DecodedInstruction|undefined)=>{
            if(i?.opcode===Opcode.LOADN)return i.d;
            if(i?.opcode!==Opcode.LOADK&&i?.opcode!==Opcode.LOADKX)return;
            const k=proto.constants[i.constantIndex??-1];
            return k?.kind==="number"&&Number.isFinite(k.value)?k.value:undefined;
          };
          const initial=scalar(seed), upper=scalar(limit), offset=choose?jump(Opcode.JUMP,choose.pc,guard.startPc):undefined;
          const bypassBody=bypass.instructions.at(-1)?.opcode===Opcode.JUMP
            ? bypass.instructions.slice(0,-1) : bypass.instructions;
          const canonical=[limit,...next.instructions.slice(0,-1)];
          if (choose && (choose.opcode===Opcode.JUMPIF||choose.opcode===Opcode.JUMPIFNOT) &&
              !protectedPcs.has(choose.pc) && offset!==undefined &&
              chooser.successors.length===2 && chooser.successors.includes(bypass.id) &&
              bypass.predecessors.length===1 && bypass.predecessors[0]===chooser.id &&
              bypass.successors.length===1 && bypass.successors[0]===body.id &&
              !bypass.instructions.some(i=>protectedPcs.has(i.pc)) &&
              seed?.a===test.a && limit.a===test.aux && limit.a!==test.a &&
              initial!==undefined && upper!==undefined && initial<upper &&
              next.instructions.slice(0,-1).every((i,j)=>{
                if(i.jumpTarget!==undefined)return false;
                if(guardSetup.has(i.opcode))return true;
                // Also admit one exact primitive increment whose scratch
                // addend is loaded immediately before use on both lanes.
                const addend=next.instructions[j-1];
                return next.instructions.length===3&&j===1&&i.opcode===Opcode.ADD&&
                  i.a===test.a&&i.b===test.a&&i.c!==test.a&&
                  addend?.a===i.c&&scalar(addend)!==undefined;
              }) &&
              canonical.length===bypassBody.length &&
              canonical.every((i,j)=>i.rawWord===bypassBody[j]!.rawWord&&i.aux===bypassBody[j]!.aux)) {
            words??=Array.from(proto.code);
            words[choose.pc]=offset;
            break;
          }
        }
      }
      // If entering the body executes an adapter, both copies of the test
      // must still execute its exact opcode. JUMPX and JUMPBACK poll the VM.
      const adapter = next === body ? undefined : next.instructions[0];
      if (adapter && (next.instructions.length !== 1 || !jumps.has(adapter.opcode) ||
          next.branch !== body.id || protectedPcs.has(adapter.pc))) continue;
      const sources = guard.predecessors.filter(id => !inside.has(id) && !cfg.blocks[id]!.unreachable)
        .map(id => cfg.blocks[id]!.instructions.at(-1)!);
      const start = words?.length ?? proto.code.length;
      if (!sources.length || sources.some(i => !jumps.has(i.opcode) || i.jumpTarget !== guard.startPc ||
          protectedPcs.has(i.pc) || jump(i.opcode, i.pc, start) === undefined)) continue;

      // Lay out the copy as [setup, test (+ AUX), fallthrough jump, taken jump].
      // The test jumps over exactly one word regardless of its instruction width.
      const fallPc = start + guard.endPc - guard.startPc;
      const routes = [guard.fallthrough, guard.branch].map((id, n) => {
        if (adapter && id === next.id) return { word: jump(adapter.opcode, fallPc + n, body.startPc), origin: adapter.pc };
        return { word: jump(Opcode.JUMP, fallPc + n, cfg.blocks[id]!.startPc), origin: test.pc };
      });
      if (routes.some(route => route.word === undefined)) continue;
      words ??= Array.from(proto.code);
      for (const i of sources) words[i.pc] = jump(i.opcode, i.pc, start)!;
      for (let pc = guard.startPc; pc < guard.endPc; pc++) {
        words.push(pc === test.pc ? encodeAd(test.opcode, test.a, test.width) : proto.code[pc]!);
        origins.push(pc);
      }
      for (const route of routes) {
        words.push(route.word!);
        origins.push(route.origin);
      }
      break;
    }
  }
  if (!words) return proto;
  const code = Uint32Array.from(words), instructions = decodeCodeStream(code, proto.constants.length);
  const sourcePc = (pc: number) => pc < proto.code.length ? pc : origins[pc - proto.code.length]!;
  const original = new Map(insns.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of instructions) i.originalPc = original.get(sourcePc(i.pc))!;
  const line = (pc: number) => lineAt(proto, sourcePc(pc)) ?? proto.lineDefined;
  return { ...proto, code, instructions, lineInfo: proto.lineInfo && {
    lineGapLog2: 0, deltas: new Uint8Array(code.length),
    absolute: Int32Array.from(code, (_, pc) => line(pc) - (pc ? line(pc - 1) : 0)),
  } };
}


/** When the exact initial numeric value already passes a while
 * guard, both physical copies can use the native header. Match the
 * entire primitive update packet and both exact continuation PCs. */
function joinKnownFirstWhilePacket(proto:Prototype):Prototype {
 if(proto.locals.length||proto.feedback.length||proto.instructions.length>4500)return proto;
 const ops=proto.instructions;
 const byPc=new Map(ops.map((i,n)=>[i.pc,n]));
 const at=(pc:number|undefined)=>pc===undefined?undefined:ops[byPc.get(pc)??-1];
 const next=(i:DecodedInstruction)=>at(i.pc+i.width);
 const scalar=(i:DecodedInstruction)=>{
  if(i.opcode===Opcode.LOADN)return i.d;
  const c=(i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)?proto.constants[i.constantIndex??-1]:undefined;
  return c?.kind==="number"&&Number.isFinite(c.value)?c.value:undefined;
 };
 if(!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
 const cfg=buildControlFlowGraph(proto);
 const covered=(pc:number)=>ops.some(i=>i.jumpTarget!==undefined&&i.pc<=pc&&pc<=i.jumpTarget&&
     (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT));
 const trim=(pc:number|undefined):number|undefined=>{
  for(let n=0;n<4&&pc!==undefined;n++){
   const i=at(pc);
   if(!i||covered(pc))return;
   if(i.opcode!==Opcode.JUMP)return pc;
   pc=i.jumpTarget;
  }
 };
 for(let n=1;n+2<ops.length;n++){
  const choose=ops[n]!, initial=ops[n-1]!;
  if((choose.opcode!==Opcode.JUMPIF&&choose.opcode!==Opcode.JUMPIFNOT)||choose.jumpTarget===undefined||
     choose.jumpTarget<=choose.pc||choose.jumpTarget-choose.pc>35||covered(choose.pc))continue;
  const home=cfg.blockOfPc.get(choose.pc);
  if(home===undefined||cfg.blockOfPc.get(initial.pc)!==home||cfg.blocks[home]!.unreachable)continue;
  const first=next(choose), limit=at(choose.jumpTarget);
  if(!first||!limit||first.rawWord!==limit.rawWord||first.aux!==limit.aux||limit.a===initial.a||
     covered(first.pc)||covered(limit.pc))continue;
  const known=scalar(initial), bound=scalar(limit), guard=next(limit);
  if(known===undefined||bound===undefined||!(known<bound)||guard?.opcode!==Opcode.JUMPIFNOTLT||
     guard.a!==initial.a||guard.aux!==limit.a||covered(guard.pc))continue;
  // The actual recurring header must be reached by a native poll.
  if(!ops.some(i=>i.opcode===Opcode.JUMPBACK&&i.jumpTarget===limit.pc&&i.pc>=first.pc))continue;
  let x=next(first),y=next(guard),copied=0;
  for(;copied<7&&x&&y;copied++){
   if(covered(x.pc)||covered(y.pc))break;
   // The constant-number equality packet keeps its constant and polarity
   // in AUX; the relative branch word may differ across copies.
   if((x.opcode===Opcode.JUMPIFNOTEQ||x.opcode===Opcode.JUMPXEQKN)&&
      y.opcode===x.opcode&&x.a===y.a&&x.aux===y.aux&&copied>=2){
    const yes=trim(x.jumpTarget), no=trim(next(x)?.pc);
    if(yes===undefined||no===undefined||yes===no||yes!==trim(y.jumpTarget)||no!==trim(next(y)?.pc))break;
    const code=proto.code.slice();code[choose.pc]=encodeAd(Opcode.JUMP,0,limit.pc-choose.pc-1);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [i,o] of instructions.entries())o.originalPc=ops[i]!.originalPc??o.pc;
    return {...proto,code,instructions};
   }
   if(x.rawWord!==y.rawWord||x.aux!==y.aux||x.jumpTarget!==undefined||y.jumpTarget!==undefined||
      (x.opcode!==Opcode.ADDK&&x.opcode!==Opcode.MULK&&scalar(x)===undefined))break;
   if(copied===0&&(x.opcode!==Opcode.ADDK||x.a!==initial.a||x.b!==initial.a))break;
   if((x.opcode===Opcode.ADDK||x.opcode===Opcode.MULK)&&
      (x.b!==initial.a||proto.constants[x.c]?.kind!=="number"))break;
   x=next(x);y=next(y);
  }
 }
 return proto;
}

/** A first repeat trip can start in one of two identical entry graphs.
 * Match every bounded route to the same physical body/condition so that
 * only ordinary adapter jumps can differ. Keep the original VM poll. */
function joinMirroredRepeatEntry(proto:Prototype,cfg:ReturnType<typeof buildControlFlowGraph>,
  protectedPcs:Set<number>,components:ReturnType<typeof findCyclicComponents>):Prototype {
  const ops=proto.instructions;
  const byPc=new Map(ops.map(i=>[i.pc,i]));
  const straight=new Set([Opcode.LOADN,Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,
    Opcode.MOVE,Opcode.ADD,Opcode.ADDK,Opcode.GETTABLE,Opcode.GETTABLEN,Opcode.GETTABLEKS]);
  const primitiveLoad=(i:DecodedInstruction)=>{
    if(i.opcode===Opcode.LOADN||i.opcode===Opcode.LOADNIL||i.opcode===Opcode.LOADB)return true;
    const k=proto.constants[i.constantIndex??-1];
    return (i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)&&
      (k?.kind==="nil"||k?.kind==="number"||k?.kind==="string"||k?.kind==="boolean");
  };
  for(const component of components){
    const inside=new Set(component);
    const entries=component.flatMap(id=>{
      const b=cfg.blocks[id]!;
      const poll=b.instructions.at(-1);
      return !b.unreachable&&poll?.opcode===Opcode.JUMPBACK&&b.branch!==undefined&&inside.has(b.branch)
        ? [cfg.blocks[b.branch]!.startPc] : [];
    });
    const plain=entries.length===0;
    if(plain){
      // A laid-out repeat can use an ordinary adapter rather than a
      // JUMPBACK. Accept the unique backward bridge owned by a real
      // length-based terminating latch, not an arbitrary internal jump.
      for(const id of component){
        const bridge=cfg.blocks[id]!;
        const go=bridge.instructions.length===1?bridge.instructions[0]:undefined;
        const pred=bridge.predecessors.length===1?cfg.blocks[bridge.predecessors[0]!]:undefined;
        const test=pred?.instructions.at(-1), len=pred?.instructions.at(-2);
        if(go?.opcode===Opcode.JUMP&&go.jumpTarget!==undefined&&go.jumpTarget<go.pc&&
           bridge.branch!==undefined&&inside.has(bridge.branch)&&pred&&inside.has(pred.id)&&
           pred.successors.length===2&&pred.successors.some(s=>!inside.has(s))&&
           (test?.opcode===Opcode.JUMPIFLE||test?.opcode===Opcode.JUMPIFNOTLE)&&
           len?.opcode===Opcode.LENGTH&&(test.a===len.a||test.aux===len.a)&&!protectedPcs.has(go.pc)) {
          entries.push(cfg.blocks[bridge.branch]!.startPc);
        }
      }
    }
    if(entries.length!==1)continue;
    const head=entries[0]!;
    const header=cfg.blocks[cfg.blockOfPc.get(head)??-1];
    if(!header)continue;
    const entryIndex=ops.indexOf(header.instructions[0]!);
    const choosers=plain?ops.slice(Math.max(0,entryIndex-32),entryIndex):header.predecessors.flatMap(pred=>{
      const b=cfg.blocks[pred]!;
      if(inside.has(pred)||b.unreachable)return [];
      const i=b.instructions.at(-1);return i?[i]:[];
    });
    for(const choose of choosers){
      if(!choose||choose.opcode!==Opcode.JUMPIF&&choose.opcode!==Opcode.JUMPIFNOT)continue;
      const home=cfg.blockOfPc.get(choose.pc), branch=choose.jumpTarget, fall=choose.pc+choose.width;
      if(home===undefined||inside.has(home)||cfg.blocks[home]?.unreachable||
         cfg.blocks[home]?.instructions.at(-1)!==choose||
         protectedPcs.has(choose.pc)||branch===undefined||
         !plain&&branch!==head&&fall!==head||branch===fall||branch<=choose.pc||Math.abs(branch-fall)>100)continue;
      const trim=(start:number)=>{
        let pc=start;
        for(let n=0;n<5;n++){
          const i=byPc.get(pc);
          if(!i||protectedPcs.has(pc))return pc;
          if(i.opcode===Opcode.NOP)pc+=i.width;
          else if(i.opcode===Opcode.JUMP&&i.jumpTarget!==undefined)pc=i.jumpTarget;
          else return pc;
        }
        return pc;
      };
      let budget=78, common=0;
      const active=new Set<string>();
      const equivalent=(a:number,b:number,prior?:number):boolean=>{
        if(--budget<0)return false;
        a=trim(a);b=trim(b);
        if(a===b){
          const shared=byPc.get(a), call=shared?.call;
          // An open call belongs to the downstream stack-top-aware pass,
          // even when both lanes arrive at the same physical instruction.
          if(call?.argumentCount==="multret"||call?.resultCount==="multret")return false;
          const ok=inside.has(cfg.blockOfPc.get(a)??-1);
          if(ok)common++;
          return ok;
        }
        const x=byPc.get(a),y=byPc.get(b),key=a+":"+b+":"+(prior??-1);
        if(!x||!y||x.opcode!==y.opcode||protectedPcs.has(a)||protectedPcs.has(b)||active.has(key)||
           a<=choose.pc||b<=choose.pc||Math.max(a,b)-choose.pc>180)return false;
        const nx=a+x.width,ny=b+y.width;
        active.add(key);
        let result=false;
        if(x.jumpTarget!==undefined&&y.jumpTarget!==undefined){
          const intrinsic=x.opcode===Opcode.JUMPXEQKNIL||x.opcode===Opcode.JUMPXEQKB||
            x.opcode===Opcode.JUMPXEQKN||x.opcode===Opcode.JUMPXEQKS;
          const primitiveEq=(x.opcode===Opcode.JUMPIFEQ||x.opcode===Opcode.JUMPIFNOTEQ)&&prior!==undefined&&x.aux===prior;
          result=(intrinsic||primitiveEq)&&x.a===y.a&&x.aux===y.aux&&
            equivalent(x.jumpTarget,y.jumpTarget)&&equivalent(nx,ny);
        }else if(straight.has(x.opcode)&&x.rawWord===y.rawWord&&x.aux===y.aux&&
                 x.jumpTarget===undefined&&y.jumpTarget===undefined){
          result=equivalent(nx,ny,primitiveLoad(x)?x.a:undefined);
        }
        active.delete(key);
        return result;
      };
      if(!(plain?equivalent(fall,head)&&equivalent(branch,head):equivalent(fall,branch))||!common)continue;
      const word=jump(Opcode.JUMP,choose.pc,head);
      if(word===undefined)continue;
      const code=proto.code.slice();code[choose.pc]=word;
      const instructions=decodeCodeStream(code,proto.constants.length);
      for(const [n,i] of instructions.entries())i.originalPc=ops[n]!.originalPc??i.pc;
      return {...proto,code,instructions};
    }
  }
  return proto;
}

/** When a repeat's condition directly enters its next increment,
 * its first trip may be a matching suffix in the initial block. Retain
 * that block's initialization, but enter the native body at its increment. */
function joinMirroredDirectRepeatEntry(proto:Prototype,cfg:ReturnType<typeof buildControlFlowGraph>,
  protectedPcs:Set<number>,components:ReturnType<typeof findCyclicComponents>):Prototype {
  const ops=proto.instructions;
  const through=(id:number|undefined)=>{
    const seen=new Set<number>();
    while(id!==undefined&&seen.size<6&&!seen.has(id)){
      seen.add(id);
      const b=cfg.blocks[id]!, i=b.instructions[0];
      if(b.instructions.length!==1||i?.opcode!==Opcode.JUMP||protectedPcs.has(i.pc))return id;
      id=b.branch;
    }
  };
  const comparisons=new Set([Opcode.JUMPIFLT,Opcode.JUMPIFLE,Opcode.JUMPIFNOTLT,Opcode.JUMPIFNOTLE]);
  const eq=new Set([Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ]);
  for(const component of components){
    const inside=new Set(component);
    if(component.some(id=>cfg.blocks[id]!.instructions.some(i=>i.opcode===Opcode.JUMPBACK)))continue;
    const latches=component.map(id=>cfg.blocks[id]!).filter(b=>
      b.successors.length===2&&b.successors.some(s=>!inside.has(s))&&comparisons.has(b.instructions.at(-1)!.opcode));
    if(latches.length!==1)continue;
    const terminal=latches[0]!, test=terminal.instructions.at(-1)!;
    const next=terminal.successors.find(s=>inside.has(s));
    if(next===undefined)continue;
    const canonical=cfg.blocks[next]!;
    if(canonical.instructions.length!==3||canonical.instructions.some(i=>protectedPcs.has(i.pc)))continue;
    const [add,constant,guard]=canonical.instructions;
    if(!add||!constant||!guard||(add.opcode!==Opcode.ADD&&add.opcode!==Opcode.ADDK)||add.a!==add.b||
       test.a!==add.a&&test.aux!==add.a||constant.a===add.a||!eq.has(guard.opcode)||
       guard.a!==add.a||guard.aux!==constant.a)continue;
    const k=proto.constants[constant.constantIndex??-1];
    if(constant.opcode!==Opcode.LOADN&&
       !((constant.opcode===Opcode.LOADK||constant.opcode===Opcode.LOADKX)&&k?.kind==="number"))continue;
    const candidates=new Set(component.flatMap(id=>cfg.blocks[id]!.predecessors.filter(p=>!inside.has(p))));
    const matches=[...candidates].flatMap(id=>{
      const b=cfg.blocks[id]!;
      if(b.unreachable||b.successors.length!==2||!b.successors.every(x=>inside.has(x)))return [];
      const [x,y,z]=b.instructions.slice(-3);
      if(!x||!y||!z||[x,y,z].some(i=>protectedPcs.has(i.pc))||
         x.rawWord!==add.rawWord||x.aux!==add.aux||y.rawWord!==constant.rawWord||y.aux!==constant.aux||
         z.opcode!==guard.opcode||z.a!==guard.a||z.aux!==guard.aux)return [];
      const fall=through(b.fallthrough),branch=through(b.branch);
      if(fall===undefined||branch===undefined||fall!==through(canonical.fallthrough)||branch!==through(canonical.branch))return [];
      if([fall,branch].some(id=>{
        const call=cfg.blocks[id]?.instructions[0]?.call;
        return call?.argumentCount==="multret"||call?.resultCount==="multret";
      }))return [];
      return [x];
    });
    if(matches.length!==1)continue;
    const first=matches[0]!, word=jump(Opcode.JUMP,first.pc,canonical.startPc);
    if(word===undefined)continue;
    const code=proto.code.slice();code[first.pc]=word;
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [i,op] of instructions.entries())op.originalPc=ops[i]!.originalPc??op.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** A peeled first numeric iteration can start in two byte-for-byte copies of
 * a straight fixed-result body. Join only the exact native latch branch, so
 * the preheader and subsequent iterations enter the same observable body. */
export function joinCopiedNumericCallBody(proto:Prototype,children:readonly Prototype[]=[]):Prototype {
  proto = shareIdenticalNumericFastPrelude(shareOpenProducerBeforeNamecall(shareDirectOpenCallArms(proto)));
  const insns=proto.instructions;
  if(proto.locals.length || proto.feedback.length ||
     !insns.some((i,at)=>i.opcode===Opcode.FORNPREP &&
       (insns[at+1]?.opcode===Opcode.JUMPIF||insns[at+1]?.opcode===Opcode.JUMPIFNOT))) return proto;
  const cfg=buildControlFlowGraph(proto);
  const blockAt=(pc:number|undefined)=>pc===undefined?undefined:cfg.blocks[cfg.blockOfPc.get(pc)??-1];
  const protect=insns.flatMap(i=>i.jumpTarget!==undefined &&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const covered=(pc:number)=>protect.some(([start,end])=>start<=pc&&pc<=end);
  const setup=new Set([Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.MOVE,Opcode.LOADN,Opcode.LOADNIL,
    Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,Opcode.NOP]);
  const through=(id:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    while(id!==undefined&&seen.size<8&&!seen.has(id)){
      seen.add(id);
      const b=cfg.blocks[id]!;
      const i=b.instructions[0];
      if(b.instructions.length!==1||i?.opcode!==Opcode.JUMP||covered(i.pc))return id;
      id=b.branch;
    }
  };
  const lane=(id:number|undefined)=>{
    const b=id===undefined?undefined:cfg.blocks[id];
    if(!b||b.successors.length!==1)return;
    const a=b.instructions.at(-1)?.opcode===Opcode.JUMP?b.instructions.slice(0,-1):b.instructions;
    if(a.length<2||a.length>12||a.some(i=>covered(i.pc)||i.jumpTarget!==undefined))return;
    const call=a.at(-1)!;
    if((call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.b<2||call.c!==1||
      !a.slice(0,-1).every(i=>setup.has(i.opcode)))return;
    return {b,body:a,tail:through(b.successors[0])};
  };
  const fastOps = new Set([Opcode.FASTCALL1,Opcode.FASTCALL2,Opcode.FASTCALL2K,Opcode.FASTCALL3]);
  const protectedLane = (id: number | undefined, base: number) => {
    const b = id === undefined ? undefined : cfg.blocks[id];
    if (!b || b.successors.length !== 1) return;
    const last = b.instructions.at(-1);
    if (last?.opcode === Opcode.JUMP && covered(last.pc)) return;
    const a = last?.opcode === Opcode.JUMP ? b.instructions.slice(0,-1) : b.instructions;
    const fast = a.filter(i => fastOps.has(i.opcode));
    if (a.length < 3 || a.length > 18 || fast.length !== 1) return;
    const builtin = fast[0]!;
    if (a.some(i => i !== builtin && i.jumpTarget !== undefined ||
        i.defs.some(r => r >= base && r <= base+2))) return;
    const fallback = a.find(i => i.pc+i.width === builtin.jumpTarget);
    if (!fallback || fallback.pc <= builtin.pc || fallback.opcode !== Opcode.CALL ||
        fallback.b === 0 || fallback.c === 0) return;
    // An indexed transfer can be the common leading effect of both
    // copied packets. Require the live loop index and the same explicit
    // FASTCALL2/fallback operand slot, not a loose load in its shim.
    const indexed = a[0]?.opcode === Opcode.GETTABLE && a[1] === builtin && builtin.opcode === Opcode.FASTCALL2 &&
      a[0].c === base+2 && a[0].a === (builtin.aux ?? -1) && a[0].a === fallback.a+2 ? a[0] : undefined;
    if (!a.every(i => i === builtin || i === fallback || i === indexed ||
        (i.pc < fallback.pc ? setup.has(i.opcode) : i.opcode === Opcode.NOP || i.opcode === Opcode.MOVE))) return;
    // The only special window in this lane is the same explicit native
    // fast/fallback packet. Both copies still own their original CALL.
    if (protect.some(([lo,hi]) => lo !== builtin.pc && lo <= a.at(-1)!.pc && hi >= a[0]!.pc)) return;
    return {b,body:a.filter(i=>i.opcode!==Opcode.NOP),tail:through(b.successors[0])};
  };
  // Some first-iteration copies end before the call: the bytecode joins
  // those argument setups into a single continuation that owns the call.
  const prefix=(id:number|undefined,base:number)=>{
    const b=id===undefined?undefined:cfg.blocks[id];
    if(!b||b.successors.length!==1)return;
    const last=b.instructions.at(-1);
    if(last&&covered(last.pc))return;
    const a=last?.opcode===Opcode.JUMP?b.instructions.slice(0,-1):b.instructions;
    if(a.length<2||a.length>12||a.some(i=>covered(i.pc)||i.jumpTarget!==undefined))return;
    const indexRegister=base+2;
    for(let k=0;k<a.length;k++){
      const i=a[k]!;
      if(i.opcode!==Opcode.NOP&&i.a>=base&&i.a<=indexRegister)return;
      if(setup.has(i.opcode)||i.opcode===Opcode.LENGTH||i.opcode===Opcode.ADD||i.opcode===Opcode.MULK||i.opcode===Opcode.SETTABLE)continue;
      if(i.opcode===Opcode.SUBRK&&i.c===indexRegister&&proto.constants[i.b]?.kind==="number")continue;
      if(i.opcode!==Opcode.NEWCLOSURE)return;
      const child=children[proto.childProtoIds[i.d]??-1], cap=a[k+1];
      // The fresh closure captures the current numeric index by value.
      // No reads or writes of upvalue cells or reassignment of the index.
      if(child?.numUpvalues!==1||cap?.opcode!==Opcode.CAPTURE||cap.a!==CaptureType.VAL||cap.b!==indexRegister)return;
      k++;
    }
    return {b,body:a,tail:through(b.successors[0])};
  };
  // Some numeric entries copy the private table/closure construction before
  // a shared call body. Require the complete copy, including the import and
  // setter, and no captured bindings on the closure template.
  const closedTableLane = (id: number | undefined, base: number) => {
    const b=id===undefined?undefined:cfg.blocks[id];
    if(!b||b.successors.length!==1||b.instructions.some(i=>covered(i.pc)))return;
    const end=b.instructions.at(-1);
    const body=end?.opcode===Opcode.JUMP?b.instructions.slice(0,-1):b.instructions;
    const [get,table,closure,write]=body;
    if(body.length!==4||get?.opcode!==Opcode.GETIMPORT||table?.opcode!==Opcode.DUPTABLE||
       closure?.opcode!==Opcode.DUPCLOSURE||write?.opcode!==Opcode.SETTABLEKS||
       write.a!==closure.a||write.b!==table.a||
       new Set([get.a,table.a,closure.a]).size!==3||
       [get.a,table.a,closure.a].some(r=>r>=base&&r<=base+2))return;
    const child=proto.constants[closure.constantIndex??-1];
    if(child?.kind!=="closure"||children[child.protoId]?.numUpvalues!==0)return;
    return {b,body,tail:through(b.successors[0])};
  };
  const capturedLane = (id: number | undefined, base: number) => {
    const b = id === undefined ? undefined : cfg.blocks[id];
    if (!b || b.successors.length !== 1) return;
    const end = b.instructions.at(-1);
    const body = end?.opcode === Opcode.JUMP ? b.instructions.slice(0,-1) : b.instructions;
    if (body.length !== 5 || b.instructions.some(i=>covered(i.pc))) return;
    const [load, mul, closure, cell, index] = body;
    if (!load || !mul || !closure || !cell || !index ||
        load.opcode !== Opcode.LOADK || proto.constants[load.constantIndex??-1]?.kind !== "number" ||
        mul.opcode !== Opcode.MUL || mul.b !== base+2 || mul.c !== load.a ||
        closure.opcode !== Opcode.NEWCLOSURE ||
        children[proto.childProtoIds[closure.d]??-1]?.numUpvalues !== 2 ||
        cell.opcode !== Opcode.CAPTURE || cell.capture?.type !== CaptureType.REF || cell.capture.source !== mul.a ||
        index.opcode !== Opcode.CAPTURE || index.capture?.type !== CaptureType.VAL || index.capture.source !== base+2 ||
        new Set([load.a,mul.a,closure.a]).size !== 3 ||
        [load.a,mul.a,closure.a].some(r=>r>=base&&r<=base+2)) return;
    return { b, body, tail: through(b.successors[0]), cell: mul.a, closure: closure.a };

  };
  const terminalByEntry=new Map<number, ReturnType<typeof buildControlFlowGraph>["blocks"]>();
  for(const b of cfg.blocks) {
    const i=b.instructions.at(-1);
    if(!b.unreachable&&i?.opcode===Opcode.FORNLOOP&&b.branch!==undefined){
      const hits=terminalByEntry.get(b.branch)??[];
      hits.push(b); terminalByEntry.set(b.branch,hits);
    }
  }
  const origins=new Map(insns.map(i=>[i.pc,i.originalPc??i.pc]));
  let words:Uint32Array|undefined;
  for(const [at,prep] of insns.entries()){
    if(prep.opcode!==Opcode.FORNPREP)continue;
    const test=insns[at+1], pre=blockAt(prep.pc), chooser=blockAt(test?.pc);
    if(!test||!pre||!chooser||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||
       chooser.instructions.length!==1||chooser.predecessors.length!==1||chooser.predecessors[0]!==pre.id||
       covered(test.pc))continue;
    const ca=closedTableLane(chooser.fallthrough,prep.a), cb=closedTableLane(chooser.branch,prep.a);
    if(ca&&cb&&ca.b!==cb.b&&ca.tail!==undefined&&ca.tail===cb.tail&&
       ca.body.every((i,j)=>i.rawWord===cb.body[j]!.rawWord&&i.aux===cb.body[j]!.aux)) {
      const tail=cfg.blocks[ca.tail]!, step=tail.instructions.at(-1), exit=through(tail.fallthrough);
      if(step?.opcode===Opcode.FORNLOOP&&step.a===prep.a&&!covered(step.pc)&&
         exit!==undefined&&exit===through(blockAt(prep.jumpTarget)?.id)) {
        const next=through(tail.branch);
        if(next===ca.b.id||next===cb.b.id) {
          const delta=cfg.blocks[next]!.startPc-test.pc-1;
          if(delta>=-32768&&delta<=32767) {
            words??=proto.code.slice();words[test.pc]=encodeAd(Opcode.JUMP,0,delta);
            continue;
          }
        }
      }
    }
    const capturedA=capturedLane(chooser.fallthrough,prep.a), capturedB=capturedLane(chooser.branch,prep.a);
    if(capturedA&&capturedB&&capturedA.b!==capturedB.b&&capturedA.tail!==undefined&&capturedA.tail===capturedB.tail&&capturedA.cell===capturedB.cell&&capturedA.body.length===capturedB.body.length&&
       capturedA.body.every((i,j)=>i.rawWord===capturedB.body[j]!.rawWord&&i.aux===capturedB.body[j]!.aux)) {
      const tail=cfg.blocks[capturedA.tail]!, [store,close,step]=tail.instructions;
      const exit=through(tail.fallthrough);
      if (tail.instructions.length===3 &&
          store?.opcode===Opcode.SETTABLE && store.a===capturedA.closure && store.c===prep.a+2 &&
          store.b!==capturedA.closure && store.b!==capturedA.cell &&
          !(store.b>=prep.a&&store.b<=prep.a+2) && !covered(store.pc) &&
          close?.opcode===Opcode.CLOSEUPVALS && close.a===capturedA.cell &&
          step?.opcode===Opcode.FORNLOOP && step.a===prep.a && !covered(close.pc) && !covered(step.pc) &&
          exit!==undefined && exit===through(blockAt(prep.jumpTarget)?.id)) {
        const hit=through(tail.branch);
        if(hit===capturedA.b.id||hit===capturedB.b.id) {
          const delta=cfg.blocks[hit]!.startPc-test.pc-1;
          if(delta>=-32768&&delta<=32767) {
            words??=proto.code.slice(); words[test.pc]=encodeAd(Opcode.JUMP,0,delta);
            continue;
          }
        }
      }
    }
    const p=prefix(chooser.fallthrough,prep.a), q=prefix(chooser.branch,prep.a);
    if(p&&q&&p.b!==q.b&&p.tail!==undefined&&p.tail===q.tail&&p.body.length===q.body.length&&
       p.body.some(i=>i.opcode===Opcode.GETGLOBAL||i.opcode===Opcode.GETIMPORT||i.opcode===Opcode.SETTABLE||i.opcode===Opcode.MULK)&&
       p.body.every((i,j)=>i.rawWord===q.body[j]!.rawWord&&i.aux===q.body[j]!.aux)) {
      const exits=through(blockAt(prep.jumpTarget)?.id);
      const latches=[p.b,q.b].flatMap(x=>(terminalByEntry.get(x.id)??[]).filter(b=>{
        const step=b.instructions.at(-1)!;
        return step.a===prep.a&&step.pc>Math.max(p.b.startPc,q.b.startPc)&&
          exits!==undefined&&exits===through(b.fallthrough);
      }).map(latch=>({target:x.startPc,latch})));
      if(latches.length===1){
        const {target,latch}=latches[0]!, step=latch.instructions.at(-1)!;
        const branch=target-test.pc-1, loop=test.pc-step.pc-1;
        if(branch>=-32768&&branch<=32767&&loop>=-32768&&loop<=32767&&!covered(step.pc)) {
          words??=proto.code.slice();
          words[test.pc]=encodeAd(Opcode.JUMP,0,branch);
          words[step.pc]=encodeAd(Opcode.FORNLOOP,step.a,loop);
          continue;
        }
      }
    }
    const x=lane(chooser.fallthrough)??protectedLane(chooser.fallthrough,prep.a),
      y=lane(chooser.branch)??protectedLane(chooser.branch,prep.a);
    if(!x||!y||x.b===y.b||x.tail===undefined||x.tail!==y.tail||x.body.length!==y.body.length||
       !x.body.every((i,j)=>i.rawWord===y.body[j]!.rawWord&&i.aux===y.body[j]!.aux))continue;
    const latch=cfg.blocks[x.tail]!, step=latch.instructions[0];
    const exit=through(latch.fallthrough);
    if(latch.instructions.length!==1||step?.opcode!==Opcode.FORNLOOP||step.a!==prep.a||
       exit===undefined||exit!==through(blockAt(prep.jumpTarget)?.id))continue;
    const selected=through(latch.branch);
    if(selected!==x.b.id&&selected!==y.b.id)continue;
    const offset=cfg.blocks[selected]!.startPc-test.pc-1;
    if(offset<-32768||offset>32767)continue;
    words??=proto.code.slice(); words[test.pc]=encodeAd(Opcode.JUMP,0,offset);
  }
  if(!words)return shareCopiedOpenCompareTrip(joinIndexSnapshotTrip(proto,children));
  const instructions=decodeCodeStream(words,proto.constants.length);
  for(const i of instructions)i.originalPc=origins.get(i.pc)??i.pc;
  return shareCopiedOpenCompareTrip(joinIndexSnapshotTrip({...proto,code:words,instructions},children));
}


/** A split numeric loop can have separately laid out adapters on entry,
 * iteration and exit. Rejoin only pairs proved to execute the same
 * private register transfers and to resume at the same native instruction. */
export function joinCopiedNumericPrepStepAdapters(proto:Prototype):Prototype {
  const code=proto.instructions;
  if(proto.locals.length||proto.feedback.length||
    !code.some(i=>i.opcode===Opcode.FORNPREP))return proto;
  const index=new Map(code.map((i,n)=>[i.pc,n]));
  const protectedWindows=code.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const protectedPc=(pc:number)=>protectedWindows.some(([start,end])=>start<=pc&&pc<=end);
  const simple=new Set([Opcode.MOVE,Opcode.LOADN,Opcode.LOADNIL,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB]);
  const thread=(start:number|undefined):number|undefined=>{
    let pc=start;
    for(let step=0;pc!==undefined&&step<8;step++){
      const at=index.get(pc), i=at===undefined?undefined:code[at];
      if(!i||protectedPc(pc))return;
      if(i.opcode===Opcode.JUMP){pc=i.jumpTarget;continue;}
      if(i.opcode===Opcode.NOP){pc=code[at!+1]?.pc;continue;}
      return pc;
    }
  };
  // A truthiness test does not call a metamethod. If both routes enter the
  // same instruction, the short adapter contributes no operations or poll.
  const bypassRedundantTruthBranch=(at:number):number|undefined=>{
    const test=code[at], fall=code[at+1];
    if(!test||!fall||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||
       test.jumpTarget===undefined||protectedPc(test.pc)||protectedPc(fall.pc))return undefined;
    if(test.jumpTarget===fall.pc)return fall.pc;
    if(fall.opcode!==Opcode.JUMP||test.jumpTarget<fall.pc||fall.jumpTarget!==test.jumpTarget)return undefined;
    return test.jumpTarget;
  };
  const traverses=(left:number|undefined,right:number|undefined,requireCopy=false,allowIdenticalLookups=false):boolean=>{
    for(let n=0;n<8;n++){
      left=thread(left);right=thread(right);
      if(left===undefined||right===undefined)return false;
      // Mere pointer forwarding is not a copied loop body. Leave the
      // original first-entry/stepped edges alone when no pair was matched.
      if(left===right)return !requireCopy||n>0;
      const a=index.get(left)!,b=index.get(right)!,x=code[a]!,y=code[b]!;
      const lookup=allowIdenticalLookups&&(x.opcode===Opcode.GETGLOBAL||x.opcode===Opcode.GETIMPORT);
      if((!simple.has(x.opcode)&&!lookup)||x.opcode!==y.opcode||x.jumpTarget!==undefined||y.jumpTarget!==undefined||
         x.rawWord!==y.rawWord||x.aux!==y.aux)return false;
      left=code[a+1]?.pc;right=code[b+1]?.pc;
    }
    return false;
  };
  let words:Uint32Array|undefined;
  for(const [at,prep] of code.entries()){
    const body=code[at+1]?.pc;
    if(prep.opcode!==Opcode.FORNPREP||prep.jumpTarget===undefined||body===undefined||protectedPc(prep.pc))continue;
    const directBody=bypassRedundantTruthBranch(at+1);
    const candidates: Array<{step:typeof prep; exit:number; collapseChooser?:number}>=[];
    for(let j=at+1;j<Math.min(code.length,at+192);j++){
      const step=code[j]!,exit=code[j+1]?.pc;
      if(step.opcode!==Opcode.FORNLOOP||step.a!==prep.a||exit===undefined||
         step.jumpTarget===undefined||protectedPc(step.pc)||step.jumpTarget<prep.pc||
         (step.jumpTarget===body&&prep.jumpTarget===exit))continue;
      if(traverses(body,step.jumpTarget,true)&&traverses(prep.jumpTarget,exit)) {
        candidates.push({step,exit}); continue;
      }
      // The exit may start by loading a callee twice in the layout, but
      // either original execution still performs just one identical lookup.
      if(directBody===undefined||directBody!==step.jumpTarget||!traverses(prep.jumpTarget,exit,false,true))continue;
      candidates.push({step,exit,collapseChooser:directBody});
    }
    if(candidates.length!==1)continue;
    const {step,exit,collapseChooser}=candidates[0]!,a=exit-prep.pc-1,b=body-step.pc-1;
    if(a<-32768||a>32767||b<-32768||b>32767)continue;
    words??=proto.code.slice();
    if(collapseChooser!==undefined)words[body]=encodeAd(Opcode.JUMP,0,collapseChooser-body-1);
    words[prep.pc]=encodeAd(Opcode.FORNPREP,prep.a,a);
    words[step.pc]=encodeAd(Opcode.FORNLOOP,step.a,b);
  }
  if(!words)return proto;
  const rebuilt=decodeCodeStream(words,proto.constants.length);
  for(const i of rebuilt)i.originalPc=code[index.get(i.pc)!]?.originalPc??i.pc;
  return {...proto,code:words,instructions:rebuilt};
}

/** An initial chooser can direct entries through two copies of the same
 * counter/body prefix. The poll returns to only one copy; selecting that one
 * on the initial route restores the actual loop header without moving it. */
export function shareCopiedRepeatCounterEntry(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto);
  const protectedWindows=ops.flatMap(i=>i.jumpTarget!==undefined &&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const covered=(pc:number)=>protectedWindows.some(([lo,hi])=>lo<=pc&&pc<=hi);
  const packets=new Map<number,{tail:number; body:readonly DecodedInstruction[]}>();
  for(const b of cfg.blocks){
    if(b.unreachable||b.successors.length!==1||b.instructions.some(i=>covered(i.pc)))continue;
    const a=b.instructions.at(-1)?.opcode===Opcode.JUMP?b.instructions.slice(0,-1):b.instructions;
    if(a.length!==2||a[0]?.opcode!==Opcode.ADDK||a[0].a!==a[0].b||
       proto.constants[a[0].c]?.kind!=="number"||a[1]?.opcode!==Opcode.LOADNIL||a[0].a===a[1].a)continue;
    packets.set(b.id,{tail:b.successors[0]!,body:a});
  }
  let code:Uint32Array|undefined;
  for(const b of cfg.blocks){
    const test=b.instructions.at(-1);
    if(b.unreachable||!test||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||
       covered(test.pc)||b.branch===undefined||b.fallthrough===undefined||b.branch===b.fallthrough)continue;
    const arms=[b.branch,b.fallthrough], x=packets.get(arms[0]!), y=packets.get(arms[1]!);
    if(!x||!y||x.tail!==y.tail||x.tail<=b.id||
       !x.body.every((i,n)=>i.rawWord===y.body[n]!.rawWord&&i.aux===y.body[n]!.aux))continue;
    const canonical=arms.filter(id=>cfg.blocks[id]!.predecessors.some(pred=>{
      const src=cfg.blocks[pred]!;
      return !src.unreachable&&src.branch===id&&src.startPc>=cfg.blocks[x.tail]!.startPc&&
        src.instructions.at(-1)?.opcode===Opcode.JUMPBACK;
    }));
    if(canonical.length!==1)continue;
    const to=cfg.blocks[canonical[0]!]!.startPc, delta=to-test.pc-1;
    if(delta<0||delta>32767)continue;
    code??=proto.code.slice(); code[test.pc]=encodeAd(Opcode.JUMP,0,delta);
  }
  if(!code)return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [index,i] of instructions.entries())i.originalPc=ops[index]!.originalPc??i.pc;
  return {...proto,code,instructions};
}

/** Separate a first check that falls into a later numeric guard, including
 * the guard's exact move bridge into the actual loop header. */
export function splitPeeledNumericLatch(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.at(-1)?.opcode!==Opcode.RETURN||
    ops.some(i=>i.jumpTarget===proto.code.length)||!ops.some(i=>i.opcode===Opcode.JUMPIFNOTLT))return proto;
 const cfg=buildControlFlowGraph(proto);
 const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||
   i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget] as const]:[]);
 const covered=(i:DecodedInstruction)=>windows.some(([lo,hi])=>lo<=i.pc&&i.pc<=hi);
 for(const c of findCyclicComponents(cfg)){
  const inside=new Set(c);
  const external=(id:number)=>cfg.blocks[id]!.predecessors.filter(p=>!inside.has(p)&&!cfg.blocks[p]!.unreachable);
  const entries=c.filter(id=>id===cfg.entry||external(id).length>0);
  if(entries.length!==2||entries.includes(cfg.entry))continue;
  for(const id of entries){
   const g=cfg.blocks[id]!, body=entries.find(x=>x!==id)!;
   const t=g.instructions[0];
   if(g.instructions.length!==1||t?.opcode!==Opcode.JUMPIFNOTLT||covered(t)||
      g.fallthrough===undefined||g.branch===undefined||!inside.has(g.fallthrough)||inside.has(g.branch))continue;
   const bridge=cfg.blocks[g.fallthrough]!,[move,link]=bridge.instructions;
   if(bridge.instructions.length!==2||move?.opcode!==Opcode.MOVE||link?.opcode!==Opcode.JUMP||
      bridge.branch!==body||covered(move)||covered(link))continue;
   const sources=external(id);
   if(sources.length!==1)continue;
   const e=cfg.blocks[sources[0]!]!, load=e.instructions[0];
   if(e.instructions.length!==1||load?.opcode!==Opcode.LOADN||load.width!==1||
      load.a!==t.aux||e.fallthrough!==g.id||covered(load))continue;
   const start=proto.code.length, tail=start+1+t.width;
   const enter=jump(Opcode.JUMP,load.pc,start), repeat=jump(Opcode.JUMP,tail+1,cfg.blocks[body]!.startPc),
     outside=jump(Opcode.JUMP,tail+2,cfg.blocks[g.branch]!.startPc);
   if(enter===undefined||repeat===undefined||outside===undefined)continue;
   const words=Array.from(proto.code);
   words[load.pc]=enter;
   words.push(load.rawWord,encodeAd(t.opcode,t.a,t.width+1),t.aux!,move.rawWord,repeat,outside);
   const origins=[load.pc,t.pc,t.pc+1,move.pc,link.pc,t.pc];
   const code=Uint32Array.from(words), instructions=decodeCodeStream(code,proto.constants.length);
   const src=(pc:number)=>pc<proto.code.length?pc:origins[pc-proto.code.length]!;
   const byPc=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
   for(const i of instructions)i.originalPc=byPc.get(src(i.pc))??src(i.pc);
   const line=(pc:number)=>lineAt(proto,src(pc))??proto.lineDefined;
   return {...proto,code,instructions,lineInfo:proto.lineInfo&&{
    lineGapLog2:0,deltas:new Uint8Array(code.length),
    absolute:Int32Array.from(code,(_,pc)=>line(pc)-(pc?line(pc-1):0)),
   }};
  }
 }
 return proto;
}

/** Point a split first repeat trip at its real polling header when both
 * paths set the same counter and run the same comparison with the same exits. */
export function shareCopiedRepeatCounterTest(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
 const cfg=buildControlFlowGraph(proto);
 const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||
   i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget] as const]:[]);
 const covered=(i:DecodedInstruction)=>windows.some(([lo,hi])=>lo<=i.pc&&i.pc<=hi);
 const thread=(id:number|undefined):number|undefined=>{
  const seen=new Set<number>();
  while(id!==undefined&&!seen.has(id)&&seen.size<4){
   const b=cfg.blocks[id]!;
   if(!b.instructions.every(i=>i.opcode===Opcode.JUMP||i.opcode===Opcode.NOP))return id;
   if(b.successors.length!==1||b.instructions.some(covered))return undefined;
   seen.add(id); id=b.successors[0];
  }
 };
 const packet=(id:number)=>{
  const b=cfg.blocks[id]!, [add,load,test]=b.instructions;
  if(b.unreachable||b.instructions.length!==3||add?.opcode!==Opcode.ADDK||add.a!==add.b||
     proto.constants[add.c]?.kind!=="number"||load?.opcode!==Opcode.LOADN||
     test?.opcode!==Opcode.JUMPIFLE||load.a===add.a||test.a!==load.a||test.aux!==add.a||
     b.instructions.some(covered))return undefined;
  const taken=thread(b.branch),fall=thread(b.fallthrough);
  if(taken===undefined||fall===undefined||taken===fall)return undefined;
  return {b,add,load,test,taken,fall};
 };
 let code:Uint32Array|undefined;
 for(const b of cfg.blocks){
  const test=b.instructions.at(-1);
  if(b.unreachable||!test||
     (test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||covered(test)||
     b.branch===undefined||b.fallthrough===undefined||b.branch===b.fallthrough)continue;
  const a=packet(b.branch),c=packet(b.fallthrough);
  if(!a||!c||a.taken!==c.taken||a.fall!==c.fall||
     a.add.rawWord!==c.add.rawWord||a.load.rawWord!==c.load.rawWord||
     a.test.a!==c.test.a||a.test.aux!==c.test.aux)continue;
  const matches=[a.b,c.b].filter(arm=>arm.predecessors.some(p=>{
   const s=cfg.blocks[p]!;
   return !s.unreachable&&s.branch===arm.id&&s.startPc>arm.startPc&&s.instructions.at(-1)?.opcode===Opcode.JUMPBACK;
  }));
  if(matches.length!==1||matches[0]!.startPc<=test.pc)continue;
  const word=jump(Opcode.JUMP,test.pc,matches[0]!.startPc);
  if(word===undefined)continue;
  code??=proto.code.slice();code[test.pc]=word;
 }
 if(!code)return proto;
 const instructions=decodeCodeStream(code,proto.constants.length);
 for(const [i,x] of instructions.entries())x.originalPc=ops[i]!.originalPc??x.pc;
 return {...proto,code,instructions};
}

/** Merge equivalent first and stepped repeat bodies when both copied check
 * chains reach the same one native poll or the same exit. */
export function shareRepeatBodyWithCopiedChecks(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||!ops.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
 const cfg=buildControlFlowGraph(proto);
 const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||
   i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget] as const]:[]);
 const covered=(i:DecodedInstruction)=>windows.some(([a,b])=>a<=i.pc&&i.pc<=b);
 const allowed=new Set([Opcode.ADDK,Opcode.LOADN,Opcode.LOADK,Opcode.LENGTH,Opcode.SETTABLE]);
 const through=(id:number|undefined):number|undefined=>{
  const seen=new Set<number>();
  while(id!==undefined&&!seen.has(id)&&seen.size<5){
   const b=cfg.blocks[id]!;
   if(!b.instructions.every(i=>i.opcode===Opcode.NOP||i.opcode===Opcode.JUMP))return id;
   if(b.successors.length!==1||b.instructions.some(covered))return undefined;
   seen.add(id);id=b.successors[0];
  }
 };
 const checked=(id:number|undefined,counter:number)=>{
  if(id===undefined)return;
  const b=cfg.blocks[id]!, t=b.instructions[0];
  if(b.instructions.length!==1||t?.opcode!==Opcode.JUMPXEQKN||t.a!==counter||covered(t))return;
  const fall=through(b.fallthrough),branch=through(b.branch);
  if(fall===undefined||branch===undefined||fall===branch)return;
  return {t,fall,branch};
 };
 let code:Uint32Array|undefined;
 for(const latch of cfg.blocks){
  if(latch.unreachable||latch.instructions.length!==1||latch.instructions[0]?.opcode!==Opcode.JUMPBACK||
     latch.branch===undefined||latch.instructions.some(covered))continue;
  const repeat=cfg.blocks[latch.branch]!, first=repeat.instructions[0], cmp=repeat.instructions.at(-1);
  if(repeat.instructions.length<4||repeat.instructions.length>10||!first||first.opcode!==Opcode.ADDK||
     first.a!==first.b||proto.constants[first.c]?.kind!=="number"||cmp?.opcode!==Opcode.JUMPIFNOTLT||
     repeat.instructions.some(covered)||!repeat.instructions.slice(0,-1).every(i=>allowed.has(i.opcode)&&i.jumpTarget===undefined))continue;
  const repeatExit=through(repeat.branch), tail=checked(through(repeat.fallthrough),first.a);
  if(!tail||repeatExit===undefined||tail.branch!==repeatExit||tail.fall!==latch.id)continue;
  const selectors=repeat.predecessors.map(id=>cfg.blocks[id]!).filter(b=>{
   if(b.unreachable||b.id===latch.id||b.branch!==repeat.id||b.fallthrough===undefined)return false;
   const i=b.instructions.at(-1);
   return i!==undefined&&!covered(i)&&(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT);
  });
  for(const select of selectors){
   const begin=through(select.fallthrough); if(begin===undefined||begin===repeat.id||begin>repeat.id)continue;
   const initial=cfg.blocks[begin]!, test=initial.instructions.at(-1);
   if(initial.instructions.length!==repeat.instructions.length||test?.opcode!==cmp.opcode||
      test.a!==cmp.a||test.aux!==cmp.aux||through(initial.branch)!==repeatExit||initial.instructions.some(covered)||
      !initial.instructions.slice(0,-1).every((i,j)=>i.rawWord===repeat.instructions[j]!.rawWord&&i.aux===repeat.instructions[j]!.aux))continue;
   const check=checked(through(initial.fallthrough),first.a);
   if(!check||check.t.aux!==tail.t.aux||check.fall!==tail.fall||check.branch!==tail.branch)continue;
   const replacement=jump(Opcode.JUMP,initial.startPc,repeat.startPc);
   if(replacement===undefined)continue;
   code??=proto.code.slice(); code[initial.startPc]=replacement;
  }
 }
 if(!code)return proto;
 const instructions=decodeCodeStream(code,proto.constants.length);
 for(const [i,o] of instructions.entries())o.originalPc=ops[i]!.originalPc??o.pc;
 return {...proto,code,instructions};
}
