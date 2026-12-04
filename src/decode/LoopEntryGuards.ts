import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { findCyclicComponents } from "../cfg/Cycles.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, encodeE, isFastCall, Opcode } from "./Opcode.js";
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
  const insns = proto.instructions;
  // Appending the guard must not expose it via an old fallthrough or end-of-code edge.
  if (proto.locals.length || proto.feedback.length || insns.at(-1)?.opcode !== Opcode.RETURN ||
      insns.some(i => i.jumpTarget === proto.code.length) ||
      !insns.some(i => i.jumpTarget !== undefined && i.jumpTarget <= i.pc)) return proto;
  const cfg = buildControlFlowGraph(proto);
  const protectedPcs = new Set<number>();
  for (const i of insns) {
    if (i.jumpTarget !== undefined && (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)) {
      for (let pc = i.pc; pc <= i.jumpTarget; pc++) protectedPcs.add(pc);
    }
  }
  let words: number[] | undefined;
  const origins: number[] = [];
  for (const component of findCyclicComponents(cfg)) {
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


/** A peeled first numeric iteration can start in two byte-for-byte copies of
 * a straight fixed-result body. Join only the exact native latch branch, so
 * the preheader and subsequent iterations enter the same observable body. */
export function joinCopiedNumericCallBody(proto:Prototype, lookupOnly=false):Prototype {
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
  const reads=new Set([Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,Opcode.LENGTH]);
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
    const lookup=a.some(i=>reads.has(i.opcode))&&a.every(i=>reads.has(i.opcode)||setup.has(i.opcode));
    if(lookup)return {b,body:a,tail:through(b.successors[0]),method:false,lookup:true};
    if(lookupOnly)return;
    const call=a.at(-1)!;
    if((call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.b<2||call.c===0)return;
    const namecall=a.at(-2)!;
    const method=call.opcode===Opcode.CALL && namecall.opcode===Opcode.NAMECALL &&
      namecall.a===call.a && call.c===2 && a.slice(0,-2).every(i=>setup.has(i.opcode));
    if(!method && (call.c!==1||!a.slice(0,-1).every(i=>setup.has(i.opcode))))return;
    return {b,body:a,tail:through(b.successors[0]),method,lookup:false};
  };
  const origins=new Map(insns.map(i=>[i.pc,i.originalPc??i.pc]));
  let words:Uint32Array|undefined;
  for(const [at,prep] of insns.entries()){
    if(prep.opcode!==Opcode.FORNPREP)continue;
    const test=insns[at+1], pre=blockAt(prep.pc), chooser=blockAt(test?.pc);
    if(!test||!pre||!chooser||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||
       chooser.instructions.length!==1||chooser.predecessors.length!==1||chooser.predecessors[0]!==pre.id||
       covered(test.pc))continue;
    const x=lane(chooser.fallthrough), y=lane(chooser.branch);
    if(!x||!y||x.b===y.b||x.tail===undefined||x.tail!==y.tail||x.body.length!==y.body.length||
       !x.body.every((i,j)=>i.rawWord===y.body[j]!.rawWord&&i.aux===y.body[j]!.aux))continue;
    const skip=through(blockAt(prep.jumpTarget)?.id);
    if(skip===undefined)continue;
    // For an exact packet with a fixed method result, the common successor
    // can consume the value before returning to the latch. Both lanes
    // still execute the same lookup/call and have the same continuation.
    // Do not bypass any of the continuation or the native loop poll.
    const lookup=x.lookup&&y.lookup;
    const latchFor = (latch:typeof cfg.blocks[number]) => {
      const step=latch.instructions.at(-1), selected=through(latch.branch);
      if(latch.unreachable||!lookup&&latch.instructions.length!==1||step?.opcode!==Opcode.FORNLOOP||
         step.a!==prep.a||through(latch.fallthrough)!==skip||
         (selected!==x.b.id&&selected!==y.b.id))return undefined;
      return selected;
    };
    let matches:Array<number|undefined>;
    if(lookup){
      // A table access may run a metamethod. Match the whole ordered
      // prefix exactly; only thread the inert first guard. A real latch
      // must be reachable from their one shared continuation, without
      // traversing the numeric exit or an unrelated preparation.
      if(cfg.blocks.length>512)continue;
      matches=[];
      const todo=[x.tail],seen=new Set<number>();
      while(todo.length){
        const id=todo.pop()!;
        if(id===skip||seen.has(id))continue;
        seen.add(id);
        if(seen.size>128){matches=[];break;}
        const block=cfg.blocks[id]!,selected=latchFor(block);
        if(selected!==undefined){matches.push(selected);continue;}
        if(block.id===pre.id||block.instructions.some(i=>i.opcode===Opcode.FORNPREP&&i.a===prep.a))continue;
        todo.push(...block.successors);
      }
    }else if(x.method&&y.method){
      if(cfg.blocks.length>512)continue;
      matches=cfg.blocks.flatMap(b=>{const lane=latchFor(b);return lane===undefined?[]:[lane];});
    }else matches=[latchFor(cfg.blocks[x.tail]!)];
    if(matches.length!==1 || matches[0]===undefined)continue;
    const selected=matches[0];
    const offset=cfg.blocks[selected]!.startPc-test.pc-1;
    if(offset<-32768||offset>32767)continue;
    words??=proto.code.slice(); words[test.pc]=encodeAd(Opcode.JUMP,0,offset);
  }
  if(!words)return proto;
  const instructions=decodeCodeStream(words,proto.constants.length);
  for(const i of instructions)i.originalPc=origins.get(i.pc)??i.pc;
  return {...proto,code:words,instructions};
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
  const traverses=(left:number|undefined,right:number|undefined,requireCopy=false):boolean=>{
    for(let n=0;n<8;n++){
      left=thread(left);right=thread(right);
      if(left===undefined||right===undefined)return false;
      // Mere pointer forwarding is not a copied loop body. Leave the
      // original first-entry/stepped edges alone when no pair was matched.
      if(left===right)return !requireCopy||n>0;
      const a=index.get(left)!,b=index.get(right)!,x=code[a]!,y=code[b]!;
      if(!simple.has(x.opcode)||x.opcode!==y.opcode||x.jumpTarget!==undefined||y.jumpTarget!==undefined||
         x.rawWord!==y.rawWord||x.aux!==y.aux)return false;
      left=code[a+1]?.pc;right=code[b+1]?.pc;
    }
    return false;
  };
  let words:Uint32Array|undefined;
  for(const [at,prep] of code.entries()){
    const body=code[at+1]?.pc;
    if(prep.opcode!==Opcode.FORNPREP||prep.jumpTarget===undefined||body===undefined||protectedPc(prep.pc))continue;
    const candidates: Array<{step:typeof prep; exit:number}>=[];
    for(let j=at+1;j<Math.min(code.length,at+192);j++){
      const step=code[j]!,exit=code[j+1]?.pc;
      if(step.opcode!==Opcode.FORNLOOP||step.a!==prep.a||exit===undefined||
         step.jumpTarget===undefined||protectedPc(step.pc)||step.jumpTarget<prep.pc||
         (step.jumpTarget===body&&prep.jumpTarget===exit))continue;
      if(!traverses(body,step.jumpTarget,true)||!traverses(prep.jumpTarget,exit))continue;
      candidates.push({step,exit});
    }
    if(candidates.length!==1)continue;
    const {step,exit}=candidates[0]!,a=exit-prep.pc-1,b=body-step.pc-1;
    if(a<-32768||a>32767||b<-32768||b>32767)continue;
    words??=proto.code.slice();
    words[prep.pc]=encodeAd(Opcode.FORNPREP,prep.a,a);
    words[step.pc]=encodeAd(Opcode.FORNLOOP,step.a,b);
  }
  if(!words)return proto;
  const rebuilt=decodeCodeStream(words,proto.constants.length);
  for(const i of rebuilt)i.originalPc=code[index.get(i.pc)!]?.originalPc??i.pc;
  return {...proto,code:words,instructions:rebuilt};
}
