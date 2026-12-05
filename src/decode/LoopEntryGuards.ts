import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { findCyclicComponents } from "../cfg/Cycles.js";
import { decodeCodeStream } from "./DecodedInstruction.js";
import { computeLiveness } from "../dataflow/Liveness.js";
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
export function joinCopiedNumericCallBody(proto:Prototype, entryOnly=false):Prototype {
  const insns=proto.instructions;
  if(proto.locals.length || proto.feedback.length ||
     !insns.some((i,at)=>i.opcode===Opcode.FORNPREP &&
       (insns[at+1]?.opcode===Opcode.JUMPIF||insns[at+1]?.opcode===Opcode.JUMPIFNOT))) return proto;
  const cfg=buildControlFlowGraph(proto), byPc=new Map(insns.map((i,n)=>[i.pc,n]));
  const blockAt=(pc:number|undefined)=>pc===undefined?undefined:cfg.blocks[cfg.blockOfPc.get(pc)??-1];
  const protect=insns.flatMap(i=>i.jumpTarget!==undefined &&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const covered=(pc:number)=>protect.some(([start,end])=>start<=pc&&pc<=end);
  const setup=new Set([Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.MOVE,Opcode.LOADN,Opcode.LOADNIL,
    Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,Opcode.NOP]);
  const lookupOps=new Set([Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,Opcode.LENGTH]);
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
  const closedNegationPrefix=(ops:typeof insns):boolean=>{
    const numbers=new Set<number>();
    let negations=0;
    for(const i of ops){
      if(i.opcode===Opcode.NOP)continue;
      if(i.opcode===Opcode.LOADN||
         ((i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)&&
          proto.constants[i.constantIndex??-1]?.kind==='number')){
        numbers.add(i.a);
      }else if(i.opcode===Opcode.MINUS&&numbers.has(i.b)){
        numbers.add(i.a);
        negations++;
      }else return false;
    }
    return negations>0;
  };
  type Lane = {b:typeof cfg.blocks[number]; body:typeof insns; tail:number|undefined;
    collapse?:{flag:(typeof insns)[number]; test:(typeof insns)[number]; load:(typeof insns)[number]};
    deadMove?:number; method?:boolean};
  const guardedImport=(b:typeof cfg.blocks[number]):Lane|undefined=>{
    if(cfg.blocks.length>512)return;
    const at=byPc.get(b.startPc);
    if(at===undefined)return;
    const [lookup,flag,test,stage,again,restore,jump,load,next]=insns.slice(at,at+9);
    if(!lookup||(lookup.opcode!==Opcode.GETIMPORT&&lookup.opcode!==Opcode.GETGLOBAL)||
       flag?.opcode!==Opcode.MOVE||test?.opcode!==Opcode.JUMPIFNOT||
       stage?.opcode!==Opcode.GETUPVAL||again?.opcode!==Opcode.JUMPIFNOT||
       restore?.opcode!==Opcode.MOVE||jump?.opcode!==Opcode.JUMP||
       load?.opcode!==Opcode.GETUPVAL||!next||test.jumpTarget!==again.pc||again.jumpTarget!==load.pc||
       jump.jumpTarget!==next.pc||test.a!==flag.a||again.a!==flag.a||
       restore.b!==stage.a||restore.a!==load.a||stage.b!==load.b||
       new Set([flag.a,stage.a,load.a,lookup.a]).size!==4||
       insns.slice(at,at+8).some(i=>covered(i.pc))||
       insns.some(i=>i.capture?.type===CaptureType.REF&&
         (i.capture.source===flag.a||i.capture.source===stage.a)))return;
    const stageBlock=blockAt(stage.pc), secondBlock=blockAt(again.pc), restoreBlock=blockAt(restore.pc);
    if(!stageBlock||!secondBlock||!restoreBlock||
       stageBlock.predecessors.length!==1||stageBlock.predecessors[0]!==b.id||
       secondBlock.predecessors.length!==2||
       !secondBlock.predecessors.includes(b.id)||!secondBlock.predecessors.includes(stageBlock.id)||
       restoreBlock.predecessors.length!==1||restoreBlock.predecessors[0]!==secondBlock.id)return;
    const tail=through(blockAt(next.pc)?.id);
    if(tail===undefined)return;
    // Ordinary liveness can't correlate the two tests. The only path to
    // restore with an unchanged true flag has already filled staging;
    // that use never makes its *incoming* value live through this region.
    const live=computeLiveness({...cfg,blocks:cfg.blocks.map(bb=>bb.id===restoreBlock.id?
      {...bb,instructions:bb.instructions.map(i=>i.pc===restore.pc?{...i,uses:[]}:i)}:bb)});
    if(live.liveIn[tail]?.has(flag.a)||live.liveIn[tail]?.has(stage.a))return;
    // Both paths read the same upvalue once, with no observable work
    // between the two tests of the same still-unchanged private flag.
    return {b,body:[lookup,load],tail,collapse:{flag,test,load}};
  };
  const lane=(id:number|undefined, exit=false):Lane|undefined=>{
    const b=id===undefined?undefined:cfg.blocks[id];
    if(!b)return;
    if(b.successors.length!==1)return entryOnly&&!exit?guardedImport(b):undefined;
    const a=b.instructions.at(-1)?.opcode===Opcode.JUMP?b.instructions.slice(0,-1):b.instructions;
    if(a.length<(entryOnly?1:2)||a.length>12||a.some(i=>covered(i.pc)||i.jumpTarget!==undefined))return;
    if(entryOnly){
      const exactLookup=a.some(i=>lookupOps.has(i.opcode))&&a.every(i=>lookupOps.has(i.opcode)||setup.has(i.opcode));
      const importAndUpvalue=!exit && a.length===2 &&
        (a[0]!.opcode===Opcode.GETIMPORT||a[0]!.opcode===Opcode.GETGLOBAL) && a[1]!.opcode===Opcode.GETUPVAL;
      const [lookup,move,load]=a;
      if(!exit && a.length===3 && cfg.blocks.length<=512 &&
         (lookup?.opcode===Opcode.GETGLOBAL||lookup?.opcode===Opcode.GETIMPORT) &&
         move?.opcode===Opcode.MOVE && load?.opcode===Opcode.GETUPVAL &&
         move.a!==lookup.a && move.a!==load.a &&
         !insns.some(i=>i.capture?.type===CaptureType.REF&&i.capture.source===move.a)){
        const tail=through(b.successors[0]);
        if(tail!==undefined && !computeLiveness(cfg).liveIn[tail]?.has(move.a))
          return {b,body:[lookup,load],tail,deadMove:move.pc};
      }
      const singleStore=exit && a.length===1 &&
        (a[0]!.opcode===Opcode.SETTABLE||a[0]!.opcode===Opcode.SETTABLEKS||a[0]!.opcode===Opcode.SETTABLEN);
      if(!exactLookup&&!closedNegationPrefix(a)&&!importAndUpvalue&&!singleStore)return;
      return {b,body:a,tail:through(b.successors[0])};
    }
    const call=a.at(-1)!;
    if((call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.b<2||call.c===0)return;
    const namecall=a.at(-2)!;
    const method=call.opcode===Opcode.CALL && namecall.opcode===Opcode.NAMECALL &&
      namecall.a===call.a && call.c===2 && a.slice(0,-2).every(i=>setup.has(i.opcode));
    if(!method && (call.c!==1||!a.slice(0,-1).every(i=>setup.has(i.opcode))))return;
    return {b,body:a,tail:through(b.successors[0]),method};
  };
  const preparedNumericOnEveryEntry=(start:typeof cfg.blocks[number],register:number):boolean=>{
    if(cfg.blocks.length>512||insns.some(i=>i.capture?.type===CaptureType.REF&&i.capture.source===register))return false;
    const pending=[start.id], seen=new Set<number>();
    let witnesses=0, budget=256;
    while(pending.length){
      const id=pending.pop()!;
      if(seen.has(id))continue;
      seen.add(id);
      const b=cfg.blocks[id]!;
      let proved=false;
      for(let n=b.instructions.length-1;n>=0;n--){
        const i=b.instructions[n]!;
        if(--budget<0||covered(i.pc)||i.opcode===Opcode.PREPVARARGS||i.opcode===Opcode.NATIVECALL)return false;
        if(i.opcode===Opcode.FORNPREP&&i.a<=register&&register<=i.a+2){
          // The normal VM continuation (including the empty-loop edge)
          // has coerced all three operands, or thrown without continuing.
          witnesses++; proved=true; break;
        }
        if(i.defs.includes(register)||(i.call&&i.a<=register)||
           (i.opcode===Opcode.GETVARARGS&&i.b===0&&i.a<=register))return false;
      }
      if(proved)continue;
      if(id===cfg.entry||!b.predecessors.some(pred=>!cfg.blocks[pred]!.unreachable))return false;
      pending.push(...b.predecessors.filter(pred=>!cfg.blocks[pred]!.unreachable));
    }
    return witnesses>0;
  };
  // Compare only short acyclic lookup packets ending at the same latch.
  // Read results are opaque: two indexed reads match only if their opcode
  // and ordered operands match, and neither is reordered or dropped.
  const sameLookupPacket=(first:number, repeat:number, tail:number, prepA:number,
                          numericTest:number,testPc:number):boolean=>{
    // REF aliases and open consumers can observe slots outside the ordinary
    // explicit use sets. Do not compare scratch values with those present.
    if(cfg.blocks.length>128||insns.length>2048||insns.some(i=>
      i.capture?.type===CaptureType.REF||i.opcode===Opcode.NATIVECALL||
      i.call?.argumentCount==="multret"||
      (i.opcode===Opcode.RETURN&&i.b===0)||(i.opcode===Opcode.SETLIST&&i.c===0)))return false;
    // Compute needed values in the prospective graph. Otherwise a read
    // behind an impossible guard on the displaced entry can make its own
    // scratch appear live around the outer backedge forever. The comparison
    // below still checks every ordered read, branch and post-join live value.
    const offset=cfg.blocks[repeat]!.startPc-testPc-1;
    if(offset<-32768||offset>32767)return false;
    const prospective=proto.code.slice();
    prospective[testPc]=encodeAd(Opcode.JUMP,0,offset);
    const after=buildControlFlowGraph({...proto,code:prospective,
      instructions:decodeCodeStream(prospective,proto.constants.length)});
    const afterTail=after.blockOfPc.get(cfg.blocks[tail]!.startPc);
    if(afterTail===undefined||after.blocks[afterTail]!.unreachable)return false;
    const live=computeLiveness(after).liveIn[afterTail];
    if(!live)return false;
    const numeric=new Set([prepA,prepA+1,prepA+2,numericTest]);
    let budget=112;
    const scan=(id:number, at:number, slots:Map<number,number>)=>{
      const get=(r:number)=>slots.get(r)??r;
      while(--budget>=0){
        if(id===tail && at===0)return {kind:"tail" as const, values:[...live].map(get)};
        const block=cfg.blocks[id];
        if(!block||block.unreachable)return;
        const i=block.instructions[at++];
        if(!i){
          if(block.successors.length!==1)return;
          id=block.successors[0]!;at=0;continue;
        }
        if(covered(i.pc))return;
        switch(i.opcode){
          case Opcode.NOP: break;
          case Opcode.MOVE: slots.set(i.a,get(i.b));break;
          case Opcode.JUMP:
            if(block.branch===undefined)return;
            id=block.branch;at=0;break;
          case Opcode.JUMPIF: case Opcode.JUMPIFNOT: {
            const value=get(i.a);
            const yes=i.opcode===Opcode.JUMPIF?block.branch:block.fallthrough;
            const no=i.opcode===Opcode.JUMPIF?block.fallthrough:block.branch;
            if(yes===undefined||no===undefined)return;
            if(numeric.has(value)){id=yes;at=0;break;}
            return {kind:"branch" as const, value, yes, no};
          }
          case Opcode.GETTABLE: case Opcode.GETTABLEN: case Opcode.GETTABLEKS:
            return {kind:"lookup" as const, op:i.opcode, base:get(i.b),
              key:i.opcode===Opcode.GETTABLE?get(i.c):i.opcode===Opcode.GETTABLEKS?i.constantIndex:i.c,
              dest:i.a,id,at};
          default: return;
        }
      }
    };
    const compare=(idA:number, atA:number, slotsA:Map<number,number>,
                   idB:number, atB:number, slotsB:Map<number,number>, next:number):boolean=>{
      const a=scan(idA,atA,slotsA), b=scan(idB,atB,slotsB);
      if(!a||!b)return false;
      if(a.kind==="tail"&&b.kind==="tail")return a.values.every((v,j)=>v===b.values[j]);
      if(a.kind==="branch"&&b.kind==="branch"){
        return a.value===b.value &&
          compare(a.yes,0,new Map(slotsA),b.yes,0,new Map(slotsB),next) &&
          compare(a.no,0,slotsA,b.no,0,slotsB,next);
      }
      if(a.kind!=="lookup"||b.kind!=="lookup"||a.op!==b.op||a.base!==b.base||a.key!==b.key||
         a.key===undefined)return false;
      slotsA.set(a.dest,next);slotsB.set(b.dest,next);
      return compare(a.id,a.at,slotsA,b.id,b.at,slotsB,next+1);
    };
    // All physical VM register numbers fit in one byte.
    return compare(first,0,new Map(),repeat,0,new Map(),256);
  };
  const origins=new Map(insns.map(i=>[i.pc,i.originalPc??i.pc]));
  let words:Uint32Array|undefined;
  for(const [at,prep] of insns.entries()){
    if(prep.opcode!==Opcode.FORNPREP)continue;
    const test=insns[at+1], pre=blockAt(prep.pc), chooser=blockAt(test?.pc);
    if(!test||!pre||!chooser||(test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)||
       chooser.instructions.length!==1||chooser.predecessors.length!==1||chooser.predecessors[0]!==pre.id||
       covered(test.pc))continue;
    if(entryOnly && ((test.a>=prep.a&&test.a<=prep.a+2)||preparedNumericOnEveryEntry(pre,test.a))) {
      // Every reaching path has coerced this VM register to a number and
      // has not overwritten it. Zero, NaN and infinities are truthy too.
      // Only this exclusive entry test changes; native prep/step and the
      // existing zero-trip and exhaustion paths remain untouched.
      const selected=through(test.opcode===Opcode.JUMPIF?chooser.branch:chooser.fallthrough);
      const skip=through(blockAt(prep.jumpTarget)?.id);
      if(selected!==undefined && skip!==undefined && selected!==skip) {
        const latches=cfg.blocks.filter(latch=>{
          const step=latch.instructions.at(-1);
          return !latch.unreachable&&step?.opcode===Opcode.FORNLOOP&&step.a===prep.a;
        });
        const exact=latches.some(latch=>through(latch.branch)===selected);
        const latch=latches.length===1?latches[0]:undefined;
        const repeat=through(latch?.branch);
        const destination=exact?selected:
          latch&&repeat!==undefined&&repeat!==skip&&repeat!==latch.id&&selected!==latch.id&&
          sameLookupPacket(selected,repeat,latch.id,prep.a,test.a,test.pc)?repeat:undefined;
        if(destination!==undefined){
          const offset=cfg.blocks[destination]!.startPc-test.pc-1;
          if(offset>=-32768 && offset<=32767) {
            words??=proto.code.slice();words[test.pc]=encodeAd(Opcode.JUMP,0,offset);
            continue;
          }
        }
      }
    }
    const x=lane(chooser.fallthrough), y=lane(chooser.branch);
    if(!x||!y||x.b===y.b||x.tail===undefined||x.tail!==y.tail||x.body.length!==y.body.length||
       !x.body.every((i,j)=>i.rawWord===y.body[j]!.rawWord&&i.aux===y.body[j]!.aux))continue;
    const skip=through(blockAt(prep.jumpTarget)?.id);
    if(skip===undefined)continue;
    let sharedExit:number|undefined;
    const matchLatch=(latch:typeof cfg.blocks[number]):number|undefined=>{
      const step=latch.instructions.at(-1);
      if(latch.unreachable||(!entryOnly&&latch.instructions.length!==1)||
         step?.opcode!==Opcode.FORNLOOP||step.a!==prep.a||
         (!entryOnly&&through(latch.fallthrough)!==skip))return;
      const selected=through(latch.branch);
      if(selected!==x.b.id&&selected!==y.b.id)return;
      const exhausted=through(latch.fallthrough);
      if(exhausted===skip){sharedExit=undefined;return selected;}
      // Equal exit packets can share the exhausted route as well, but
      // never collapse two different returns or replay either packet.
      const emptyExit=lane(skip,true), fullExit=lane(exhausted,true);
      if(!entryOnly||!emptyExit||!fullExit||emptyExit.tail===undefined||emptyExit.tail!==fullExit.tail||
         emptyExit.body.length!==fullExit.body.length||
         !emptyExit.body.every((i,j)=>i.rawWord===fullExit.body[j]!.rawWord&&i.aux===fullExit.body[j]!.aux))return;
      sharedExit=fullExit.b.startPc;
      return selected;
    };
    let selected:number|undefined;
    if(!entryOnly){
      if(x.method&&y.method){
        if(cfg.blocks.length>512)continue;
        const matches=cfg.blocks.flatMap(b=>{const found=matchLatch(b);return found===undefined?[]:[found];});
        if(matches.length!==1)continue;
        selected=matches[0];
      }else selected=matchLatch(cfg.blocks[x.tail]!);
    }
    else{
      // Both lanes execute the same ordered operations and reach the same
      // continuation. Search from there for the unique matching native
      // latch without crossing the empty-loop exit or another preparation.
      if(cfg.blocks.length>512)continue;
      const pending=[x.tail],seen=new Set<number>();
      let ambiguous=false;
      while(pending.length){
        const id=pending.pop()!;
        if(id===skip||seen.has(id))continue;
        seen.add(id);
        if(seen.size>128){ambiguous=true;break;}
        const block=cfg.blocks[id]!;
        if(block.unreachable||block.id===pre.id||
           block.instructions.some(i=>i.opcode===Opcode.FORNPREP&&i.a===prep.a))continue;
        const match=matchLatch(block);
        if(match!==undefined){
          if(selected!==undefined){ambiguous=true;break;}
          selected=match;
        }else pending.push(...block.successors);
      }
      if(ambiguous)continue;
    }
    if(selected===undefined)continue;
    const offset=cfg.blocks[selected]!.startPc-test.pc-1;
    if(offset<-32768||offset>32767)continue;
    const exitOffset=sharedExit===undefined?undefined:sharedExit-prep.pc-1;
    if(exitOffset!==undefined && (exitOffset< -32768 || exitOffset>32767 || covered(prep.pc)))continue;
    const packet=selected===x.b.id?x:y;
    const collapse=packet.collapse;
    const skipGuard=collapse?cfg.blocks[x.tail]!.startPc-collapse.test.pc-1:undefined;
    if(skipGuard!==undefined&&(skipGuard< -32768||skipGuard>32767))continue;
    words??=proto.code.slice(); words[test.pc]=encodeAd(Opcode.JUMP,0,offset);
    if(exitOffset!==undefined)words[prep.pc]=encodeAd(Opcode.FORNPREP,prep.a,exitOffset);
    if(packet.deadMove!==undefined)words[packet.deadMove]=0;
    if(collapse&&skipGuard!==undefined){
      words[collapse.flag.pc]=collapse.load.rawWord;
      words[collapse.test.pc]=encodeAd(Opcode.JUMP,0,skipGuard);
    }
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
