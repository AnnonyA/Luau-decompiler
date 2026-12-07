import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeDominators} from "../cfg/Dominators.js";
import {findNaturalLoops,type NaturalLoop} from "../cfg/NaturalLoops.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** A numeric loop's first trip can have a copied register setup before the
 * same lookup/arithmetic as the normal step. Keep the real native latch;
 * route only the first body entrance through its proved common packet. */
export function shareNumericFirstEntryPackets(proto:Prototype, prototypes:readonly Prototype[]=[]):Prototype {
  const first=shareEntry(proto, prototypes);
  const second=first===proto?proto:shareEntry(first, prototypes);
  return second===first ? second : shareEntry(second, prototypes);
}

function shareEntry(proto:Prototype, prototypes:readonly Prototype[]):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>4096)return proto;
  const latches=ops.filter(i=>i.opcode===Opcode.FORNLOOP);
  if(!latches.length)return proto;
  const preps=ops.flatMap((prep,n)=>{
    const step=ops[n-1];
    if(prep.opcode!==Opcode.FORNPREP)return [];
    const k=step?.constantIndex===undefined?undefined:proto.constants[step.constantIndex];
    const signed=step?.a!==prep.a+1?undefined:
      step.opcode===Opcode.LOADN?step.d:step.opcode===Opcode.LOADK&&k?.kind==="number"?k.value:undefined;
    return [{prep,step,signed}];
  });
  if(!preps.length)return proto;
  const index=new Map(ops.map((i,n)=>[i.pc,n]));
  const get=(pc:number|undefined)=>pc===undefined?undefined:ops[index.get(pc)??-1];
  const next=(i:DecodedInstruction)=>ops[index.get(i.pc)!+1]?.pc;
  const pinned=new Set<number>(),targets=new Set<number>();
  const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  for(const i of ops){
    if(i.jumpTarget===undefined)continue;
    targets.add(i.jumpTarget);
    if(!isFastCall(i.opcode)&&i.opcode!==Opcode.FINCONSTRUCT&&!(i.opcode===Opcode.LOADB&&i.c!==0))continue;
    for(let pc=i.pc+1;pc<i.jumpTarget;pc++)pinned.add(pc);
  }
  const through=(pc:number|undefined)=>{
    for(let i=0;i<8;i++){
      const op=get(pc);
      if(!op||pinned.has(op.pc))return undefined;
      if(op.opcode===Opcode.JUMP)pc=op.jumpTarget;
      else if(op.opcode===Opcode.NOP)pc=next(op);
      else return op.pc;
    }
    return undefined;
  };
  const base=Array.from({length:proto.maxStackSize},(_,n)=>"r"+n);
  const sameSnapshot=(a:string[],b:string[],slots:Iterable<number>)=>{
    for(const r of slots)if(a[r]!==b[r])return false;
    return true;
  };
  const terminalOpenBase = (ret: DecodedInstruction): number | undefined => {
    const home = cfg.blockOfPc.get(ret.pc);
    if (home === undefined) return;
    const pending = [{id: home, before: ret.pc}], seen = new Set<string>();
    while (pending.length) {
      const {id, before} = pending.pop()!;
      const key = id + ":" + before;
      if (seen.has(key) || seen.size === 8) return;
      seen.add(key);
      const block = cfg.blocks[id]!;
      const prefix = block.instructions.filter(op => op.pc < before);
      while (prefix.length && [Opcode.NOP, Opcode.CLOSEUPVALS, Opcode.JUMP].includes(prefix.at(-1)!.opcode)) prefix.pop();
      const last = prefix.at(-1);
      if (last) {
        if (last.call?.resultCount !== "multret" || last.a !== ret.a) return;
      } else {
        const preds = block.predecessors.filter(pred => !cfg.blocks[pred]!.unreachable);
        if (!preds.length || id === cfg.entry) return;
        for (const pred of preds) pending.push({id: pred, before: Infinity});
      }
    }
    return ret.a;
  };
  // Copied exits can lead through a large constructor. Keep only the most
  // recent branch fact there instead of enumerating all prior guard choices.
  const noRead=(from:number,slot:number,correlate:boolean,keepLast=false,trackScalar=false)=>{
    const budget=keepLast ? Math.min(8192,ops.length*4) : 180;
    const todo:Array<[number,Map<number,boolean>]>=[[from,new Map()]],seen=new Set<string>();
    for(let k=0;k<todo.length;k++){
      const [pc,known]=todo[k]!;
      const key=pc+":"+[...known].sort(([a],[b])=>a-b).map(([r,v])=>r+":"+Number(v)).join(",");
      if(seen.has(key))continue;
      if(seen.size>=budget)return false;
      seen.add(key);
      const i=get(pc);
      if(!i||i.uses.includes(slot)||i.opcode===Opcode.FASTCALL||i.opcode===Opcode.FASTPCALL)return false;
      const openConsumer=(i.call?.argumentCount==="multret"||i.opcode===Opcode.RETURN&&i.b===0)&&slot>=i.a||
        i.opcode===Opcode.SETLIST&&i.c===0&&slot>=i.b;
      if(openConsumer){
        if(i.opcode===Opcode.RETURN&&i.b===0&&terminalOpenBase(i)!==undefined)continue;
        const prev=ops[index.get(i.pc)!-1];
        if(targets.has(i.pc)||!prev||next(prev)!==pc||slot<prev.a||
          !(prev.call?.resultCount==="multret"||prev.opcode===Opcode.GETVARARGS&&prev.b===0))return false;
      }
      if(i.defs.includes(slot)&&i.jumpTarget===undefined&&i.call?.resultCount!=="multret"&&
         !(i.opcode===Opcode.GETVARARGS&&i.b===0))continue;
      const follow=next(i);
      if(correlate&&!refs.has(i.a)&&(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)&&i.jumpTarget!==undefined&&follow!==undefined){
        for(const [d,t] of [[i.jumpTarget,i.opcode===Opcode.JUMPIF],[follow,i.opcode===Opcode.JUMPIFNOT]] as const){
          if(known.has(i.a)&&known.get(i.a)!==t)continue;
          todo.push([d,keepLast?new Map([[i.a,t]]):new Map([...known,[i.a,t]])]);
        }
        continue;
      }
      const stable=new Map(known);
      for(const r of i.defs)stable.delete(r);
      if (trackScalar && !refs.has(i.a)) {
        // An unreachable scratch read can sit behind a constant guard
        // copied through MOVE. Follow the value, not the register name.
        const k = i.opcode === Opcode.LOADK ? proto.constants[i.constantIndex ?? -1] : undefined;
        const truth = i.opcode === Opcode.MOVE && !refs.has(i.b) ? known.get(i.b) :
          i.opcode === Opcode.LOADNIL || k?.kind === "nil" ? false : undefined;
        if (truth !== undefined) stable.set(i.a, truth);
      }
      if(keepLast&&(i.call||i.opcode===Opcode.GETVARARGS||isFastCall(i.opcode)))stable.clear();
      else if(i.call?.resultCount==="multret"||i.opcode===Opcode.GETVARARGS&&i.b===0){
        for(const r of stable.keys())if(r>=i.a)stable.delete(r);
      }
      for(const d of successors(i,follow))todo.push([d,stable]);
      if(isFastCall(i.opcode)&&i.jumpTarget!==undefined)todo.push([i.jumpTarget,new Map()]);
    }
    return true;
  };
  type Event={key:string;state:string[]};
  type Snap={state:string[];event:Event|undefined};
  const address=(i:DecodedInstruction)=>i.constantIndex===undefined?'':':'+i.constantIndex;
  type Captured = {counter:number;close:DecodedInstruction};
  const search=(origin:number,facts:Map<string,boolean>,captured:Captured|undefined)=>{
    const state=base.slice(), states=new Map<number,Snap>();
    let at:number|undefined=origin,event:Event|undefined;
    for(let steps=0;steps<23&&at!==undefined;steps++){
      const i=get(at);
      if(!i||states.has(at)||pinned.has(at))break;
      states.set(at,{state:state.slice(),event});
      let following=next(i);
      if(i.opcode===Opcode.JUMP)following=i.jumpTarget;
      else if(i.opcode===Opcode.NOP){}
      else if(i.opcode===Opcode.MOVE)state[i.a]=state[i.b]!;
      else if(i.opcode===Opcode.LOADN)state[i.a]='n'+i.d;
      else if(i.opcode===Opcode.LOADK){
        const k=i.constantIndex===undefined?undefined:proto.constants[i.constantIndex];
        state[i.a]=k?.kind==="number"&&Number.isFinite(k.value)&&!Object.is(k.value,-0)?'n'+k.value:'k'+i.constantIndex;
      }else if(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT){
        const v=state[i.a]!;
        const truth=v.startsWith('n')?true:facts.get(v);
        if(truth===undefined)return base.includes(v)?{states,split:v}:{states};
        if((i.opcode===Opcode.JUMPIF)===truth)following=i.jumpTarget;
      }else if(!event&&(captured ? i.opcode===Opcode.MUL && i.b===captured.counter && state[i.b]===base[captured.counter] &&
        state[i.c]?.startsWith("n") : i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEKS)){
        event={key:[i.opcode,...i.uses.map(r=>state[r])].join(":")+address(i),state:state.slice()};
        // A lookup metamethod can mutate an already open
        // cell. An old copy must not be confused with a later read of it.
        if(!captured)for(const slot of refs)state[slot]="after:"+state[slot];
        state[i.a]="result";
      }else break; // never cross a VM poll, allocation, closure, or call
      at=following;
    }
    return {states};
  };
  const prove=(a:number,b:number,captured?:Captured,copiedExit=false)=>{
    const todo:Array<Map<string,boolean>>=[new Map()];
    for(let k=0;k<todo.length;k++){
      if(k>=7)return false;
      const f=todo[k]!,left=search(a,f,captured),right=search(b,f,captured);
      // If both reached a common address, the remaining packet is identical
      // native code, not another guessed source-equivalent branch.
      const common=[...left.states.keys()].find(pc=>right.states.has(pc)&&left.states.get(pc)?.event&&right.states.get(pc)?.event);
      if(common===undefined){
        const s=left.split??right.split;
        if(!s||f.has(s))return false;
        todo.push(new Map([...f,[s,true]]),new Map([...f,[s,false]]));continue;
      }
      const l=left.states.get(common)!,r=right.states.get(common)!;
      if(captured){
        // The first numeric product is captured from the same fresh
        // physical cell; the actual loop step must detach it on each trip.
        const closure=get(common);
        if(closure?.opcode!==Opcode.NEWCLOSURE)return false;
        const owner=index.get(common)!+1;
        let seenCell=false;
        for(let j=owner;j<ops.length&&ops[j]!.opcode===Opcode.CAPTURE;j++){
          const c=ops[j]!.capture;
          if(c?.type===CaptureType.REF&&c.source>=captured.close.a&&l.state[c.source]==="result"&&r.state[c.source]==="result")
            seenCell=true;
        }
        if(!seenCell)return false;
      }
      if(l.event!.key!==r.event!.key||!sameSnapshot(l.event!.state,r.event!.state,refs))return false;
      for(let j=0;j<base.length;j++){
        if(l.state[j]!==r.state[j]&&(refs.has(j)||!noRead(common,j,!!captured||copiedExit,copiedExit)))return false;
      }
    }
    return true;
  };
  // Prove the entry copies together: align each observable instruction
  // and ensure continuations cannot read differing scratch slots. The
  // supported packets are a lookup and its scalar call or an ordered pretest.
  const proveCopiedEntry = (cold:number, hot:number, mode:"lookup"|"compare"|"pretest"|"reader"|"calls"|"copied-continuation"|"paired-native-exit"|"duplicated-upvalue-reader"|"copied-type-frontier"|"native-method-entry"|"fixed-fill"="lookup", nativeTruthySlot?:number):boolean => {
    // FORNPREP has validated the incoming control value. The fact
    // follows that value through moves, not later writes to its slot.
    const nativeMethod=mode==="native-method-entry";
    const duplicatedReader=mode==="duplicated-upvalue-reader";
    const typeFrontier=mode==="copied-type-frontier";
    const copiedContinuation=mode==="copied-continuation"||mode==="paired-native-exit"||duplicatedReader||typeFrontier;
    const fixedFill=mode==="fixed-fill";
    const callPackets=mode==="calls"||copiedContinuation||nativeMethod||fixedFill;
    const compare=mode==="compare", orderedPretest=mode==="pretest", upvalueTest=mode==="reader";
    if(refs.size&&mode!=="lookup"&&!nativeMethod&&!fixedFill)return false;
    type Lane = {pc:number; state:string[]};
    type Pair = {left:Lane; right:Lane; facts:ReadonlyMap<string,boolean>; effects:number;
      renamedWrite?:boolean; comparedMember?:boolean};
    const scan=(start:Lane,facts:Pair["facts"])=>{
      const trace=new Map<number,string[]>(), state=start.state.slice();
      let pc:number|undefined=start.pc;
      for(let n=0;n<24&&pc!==undefined;n++){
        const i=get(pc);
        if(!i||trace.has(pc)||(pinned.has(pc)&&!duplicatedReader))break;
        trace.set(pc,state.slice());
        if(pinned.has(pc))break; // equal frames can converge here; never interpret a pinned packet
        if(i.opcode===Opcode.JUMP){
          pc=i.jumpTarget;
          continue;
        }
        if(i.defs.some(register=>refs.has(register)))return {trace};
        if(i.opcode===Opcode.MOVE)state[i.a]=state[i.b]!;
        else if(i.opcode===Opcode.LOADN)state[i.a]="n"+i.d;
        else if(i.opcode===Opcode.LOADK)state[i.a]="k"+i.constantIndex;
        else if(i.opcode===Opcode.LOADNIL)state[i.a]="nil";
        else if(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT){
          const key=state[i.a]!;
          const truth=key.startsWith("n")?true:facts.get(key);
          if(truth===undefined)return {trace,split:key};
          pc=truth===(i.opcode===Opcode.JUMPIF)?i.jumpTarget:next(i);
          continue;
        }else if(i.opcode!==Opcode.NOP)return {trace,stop:i,state};
        pc=next(i);
      }
      return {trace};
    };
    const numericSlots=nativeTruthySlot===undefined?[]:nativeMethod||fixedFill
      ?[nativeTruthySlot,nativeTruthySlot+1,nativeTruthySlot+2]:[nativeTruthySlot];
    const work:Pair[]=[{left:{pc:cold,state:base},right:{pc:hot,state:base},
      facts:new Map(numericSlots.map(r=>[base[r]!,true])),effects:0}];
    let matchedEffect=false;
    const dead=new Map<string,boolean>();
    const isDead=(pc:number,reg:number)=>{
      const key=pc+":"+reg;
      if(!dead.has(key))dead.set(key,noRead(pc,reg,true,true,copiedContinuation&&nativeTruthySlot!==undefined));
      return dead.get(key);
    };
    for(let k=0;k<work.length;k++){
      if(k>=(nativeTruthySlot!==undefined&&mode==="copied-continuation"?72:40))return false;
      const pair=work[k]!, l=scan(pair.left,pair.facts), r=scan(pair.right,pair.facts);
      const common=[...l.trace].find(([pc,a])=>{
        const b=r.trace.get(pc);
        return b!==undefined&&a.every((v,j)=>v===b[j]||!pinned.has(pc)&&!refs.has(j)&&isDead(pc,j));
      });
      if(common){
        const [pc,state]=common, consumer=get(pc);
        // The two entries may converge before either the record read or
        // its shared numeric member test. The full live frame has already
        // agreed: nothing at or after that frontier is moved or duplicated.
        const sharedIndexedRead = nativeTruthySlot !== undefined && mode === "copied-continuation" &&
          (consumer?.opcode === Opcode.GETTABLE && pair.effects === 2 ||
            consumer?.opcode === Opcode.JUMPXEQKN && state[consumer.a]?.startsWith("matched-member:"));
        if(pair.renamedWrite&&!pair.comparedMember&&mode!=="paired-native-exit"&&!sharedIndexedRead)return false;
        // A copied upvalue load can join immediately before its one shared
        // nullary call. The effect is not duplicated, and equality here
        // was proved on both complete incoming frames.
        if(duplicatedReader&&consumer?.opcode===Opcode.CALL&&consumer.b===1&&consumer.c===2&&
          state[consumer.a]?.startsWith("up:"))matchedEffect=true;
        if(nativeMethod&&pair.effects===1&&l.stop===r.stop&&l.stop?.opcode===Opcode.NAMECALL)matchedEffect=true;
        continue;
      }
      const split=l.split??r.split;
      if(split!==undefined){
        for(const truth of [false,true])work.push({...pair,facts:new Map([...pair.facts,[split,truth]])});
        continue;
      }
      const x=l.stop,y=r.stop,a=l.state,b=r.state;
      if(!x||!y||!a||!b||x.opcode!==y.opcode||
        !sameSnapshot(a,b,refs)||
        x.uses.length!==y.uses.length||!x.uses.every((reg,j)=>a[reg]===b[y.uses[j]!]))return false;
      const enqueue=(xp:number|undefined,yp:number|undefined):boolean=>{
        if(xp===undefined||yp===undefined)return false;
        work.push({...pair,left:{pc:xp,state:a},right:{pc:yp,state:b},effects:pair.effects+1});
        return true;
      };
      if(callPackets){
        if(pair.effects>=(copiedContinuation?10:6))return false;
        if(fixedFill) {
          // Compare lookup/arithmetic/store as effects rather than assuming
          // numeric operands or plain tables. A lookup can invoke __index,
          // the store can invoke __newindex, and the call may mutate cells.
          const invalidateCells=()=>{
            for(const slot of refs)a[slot]=b[slot]=`fill-cell:${pair.effects}:${slot}`;
          };
          if(x.opcode===Opcode.GETUPVAL&&x.b===y.b) {
            a[x.a]=b[y.a]=`fill-upvalue:${pair.effects}`;
          } else if((x.opcode===Opcode.GETTABLEKS||x.opcode===Opcode.SUBK)&&x.constantIndex===y.constantIndex||
                    x.opcode===Opcode.SUB) {
            invalidateCells();
            a[x.a]=b[y.a]=`fill-value:${pair.effects}`;
            matchedEffect=true;
          } else if(x.opcode===Opcode.CALL&&x.rawWord===y.rawWord&&x.b>0&&x.c===2&&
                    ![...refs].some(slot=>slot>=x.a)) {
            for(let r=x.a+1;r<base.length;r++){
              a[r]=`fill-call-scratch:${pair.effects}:${r}:${a[r]}`;
              b[r]=`fill-call-scratch:${pair.effects}:${r}:${b[r]}`;
            }
            invalidateCells();
            a[x.a]=b[y.a]=`fill-call-result:${pair.effects}`;
            matchedEffect=true;
          } else if(x.opcode===Opcode.SETTABLE&&x.rawWord===y.rawWord) {
            invalidateCells();
            matchedEffect=true;
          } else return false;
          if(!enqueue(next(x),next(y)))return false;
          continue;
        }
        // NAMECALL can perform a lookup with effects. Align it together
        // with its fixed-arity CALL; do not drop or duplicate either.
        if(nativeMethod&&x.opcode===Opcode.NAMECALL&&x.rawWord===y.rawWord&&x.aux===y.aux){
          const left=get(next(x)),right=get(next(y));
          if(left?.opcode!==Opcode.CALL||right?.opcode!==Opcode.CALL||
            left.rawWord!==right.rawWord||left.a!==x.a||left.b<2||left.c!==2||
            targets.has(left.pc)||targets.has(right.pc)||pinned.has(x.pc+1)||pinned.has(y.pc+1)||
            [...refs].some(r=>r>=x.a))return false;
          for(let r=x.a+2;r<x.a+left.b;r++)if(a[r]===undefined||a[r]!==b[r])return false;
          for(let r=x.a+1;r<base.length;r++){
            a[r]=`method-scratch:${pair.effects}:${r}:${a[r]}`;
            b[r]=`method-scratch:${pair.effects}:${r}:${b[r]}`;
          }
          for(const r of refs)a[r]=b[r]=`method-cell:${pair.effects}:${r}`;
          a[x.a]=b[x.a]=`method-result:${pair.effects}`;
          matchedEffect=true;
          if(!enqueue(next(left),next(right)))return false;
          continue;
        }
        // A copied arithmetic producer can precede the method packet.
        // Match its operands and execute it once, including any metamethod.
        if(nativeMethod){
          if(pair.effects!==0||x.opcode!==Opcode.MUL||refs.has(x.a)||refs.has(y.a))return false;
          for(const r of refs)a[r]=b[r]=`method-cell:${pair.effects}:${r}`;
          a[x.a]=b[y.a]=`method-product:${pair.effects}`;
          if(!enqueue(next(x),next(y)))return false;
          continue;
        }
        // Align a FASTCALL1 along with the exact ordinary call it can
        // fall back to. Neither path gains nor loses a native lookup.
        if(copiedContinuation&&x.opcode===Opcode.FASTCALL1&&x.rawWord===y.rawWord){
          const lane=(fastcall:DecodedInstruction)=>{
            const move=get(next(fastcall)), imp=move&&get(next(move)), call=imp&&get(next(imp));
            if(move?.opcode!==Opcode.MOVE||imp?.opcode!==Opcode.GETIMPORT||call?.opcode!==Opcode.CALL||
              call.b!==2||call.c!==2||move.b!==fastcall.b||imp.a!==call.a||move.a!==call.a+1||
              fastcall.jumpTarget!==next(call)||[move,imp,call].some(op=>targets.has(op.pc)))return;
            return {move,imp,call};
          };
          const left=lane(x),right=lane(y);
          if(!left||!right||left.move.rawWord!==right.move.rawWord||left.imp.rawWord!==right.imp.rawWord||
            left.imp.aux!==right.imp.aux||left.call.rawWord!==right.call.rawWord)return false;
          const baseSlot=left.call.a;
          for(let reg=baseSlot+1;reg<base.length;reg++){
            a[reg]=`fast-scratch:${pair.effects}:${reg}:${a[reg]}`;
            b[reg]=`fast-scratch:${pair.effects}:${reg}:${b[reg]}`;
          }
          a[baseSlot]=b[baseSlot]=`fast-result:${pair.effects}`;
          matchedEffect=true;
          if(!enqueue(x.jumpTarget,y.jumpTarget))return false;
          continue;
        }
        const memberTest = x.uses.some(reg=>a[reg]?.startsWith("matched-member:"))&&
          x.uses.some(reg=>a[reg]?.startsWith("n")&&a[reg]!=="nil"||
            a[reg]?.startsWith("k")&&proto.constants[Number(a[reg]!.slice(1))]?.kind==="number");
        if(copiedContinuation&&(x.opcode===Opcode.JUMPIFEQ||x.opcode===Opcode.JUMPIFNOTEQ)&&
          (x.uses.some(reg=>a[reg]?.startsWith("fast-result:")||a[reg]?.startsWith("call-result:")||typeFrontier&&a[reg]?.startsWith("same-remainder:"))||memberTest)){
          if(memberTest)pair.comparedMember=true;
          if(!enqueue(x.jumpTarget,y.jumpTarget)||!enqueue(next(x),next(y)))return false;
          continue;
        }
        // The two type-test lanes must compare the same fast/fallback
        // result against the exact same literal and keep both successors.
        if(typeFrontier&&x.opcode===Opcode.JUMPXEQKS&&x.aux===y.aux&&
          a[x.a]?.startsWith("fast-result:")){
          pair.comparedMember=true;
          if(!enqueue(x.jumpTarget,y.jumpTarget)||!enqueue(next(x),next(y)))return false;
          continue;
        }
        // Align the modulo, rather than folding it: a replaced fallback
        // can still produce non-numbers, so both effects must be kept.
        if(typeFrontier&&x.opcode===Opcode.MOD&&x.rawWord===y.rawWord&&pair.comparedMember){
          a[x.a]=b[y.a]=`same-remainder:${pair.effects}`;
          if(!enqueue(next(x),next(y)))return false;
          continue;
        }
        if(copiedContinuation&&x.opcode===Opcode.JUMPXEQKN&&x.aux===y.aux&&
          (a[x.a]?.startsWith("call-result:")||a[x.a]?.startsWith("matched-member:"))){
          if (nativeTruthySlot !== undefined && a[x.a]?.startsWith("matched-member:")) pair.comparedMember = true;
          if(!enqueue(x.jumpTarget,y.jumpTarget)||!enqueue(next(x),next(y)))return false;
          continue;
        }
        if(copiedContinuation&&((x.opcode===Opcode.GETTABLEKS||x.opcode===Opcode.SUBK||x.opcode===Opcode.MODK)&&x.constantIndex===y.constantIndex||
          (x.opcode===Opcode.ADD||x.opcode===Opcode.SUB||x.opcode===Opcode.GETTABLE)&&
          (x.rawWord&~0xff00)===(y.rawWord&~0xff00))){
          if(x.a!==y.a&&(x.opcode===Opcode.ADD||x.opcode===Opcode.SUB||x.opcode===Opcode.GETTABLE))pair.renamedWrite=true;
          a[x.a]=b[y.a]=`${x.opcode===Opcode.GETTABLEKS?"matched-member":"paired-value"}:${pair.effects}`;
          matchedEffect=true;
        }else if(x.opcode===Opcode.GETUPVAL&&x.b===y.b){
          a[x.a]=b[y.a]=`up:${pair.effects}:${x.b}`;
        }else if(x.opcode===Opcode.CALL&&x.b===1&&x.c===2&&x.rawWord===y.rawWord&&a[x.a]?.startsWith("up:")){
          for(let r=x.a+1;r<base.length;r++){
            a[r]=`call-scratch:${pair.effects}:${r}:${a[r]}`;
            b[r]=`call-scratch:${pair.effects}:${r}:${b[r]}`;
          }
          a[x.a]=b[y.a]=`call-result:${pair.effects}`;
          matchedEffect=true;
        }else return false;
      }else if(upvalueTest){
        // Both lanes must read the same callback and invoke it with no
        // arguments and one result. Preserve both comparison successors.
        if(pair.effects===2&&x.opcode===Opcode.JUMPXEQKN&&x.aux===y.aux&&
          x.uses.some(r=>a[r]==="reader-result")){
          if(!enqueue(x.jumpTarget,y.jumpTarget)||!enqueue(next(x),next(y)))return false;
          continue;
        }
        if(x.rawWord!==y.rawWord||!(pair.effects===0&&x.opcode===Opcode.GETUPVAL||
          pair.effects===1&&x.opcode===Opcode.CALL&&x.b===1&&x.c===2&&a[x.a]==="reader"))return false;
        if(pair.effects===1){
          for(let r=x.a+1;r<base.length;r++){
            a[r]=`reader-scratch:${r}:${a[r]}`;
            b[r]=`reader-scratch:${r}:${b[r]}`;
          }
          matchedEffect=true;
        }
        a[x.a]=b[y.a]=pair.effects===0?"reader":"reader-result";
      }else if(orderedPretest&&pair.effects===0&&(x.opcode===Opcode.JUMPIFNOTLT||x.opcode===Opcode.JUMPIFNOTLE)){
        matchedEffect=true;
        if(!enqueue(x.jumpTarget,y.jumpTarget))return false;
      }else if(!orderedPretest&&compare&&pair.effects===2&&(x.opcode===Opcode.JUMPIFEQ||x.opcode===Opcode.JUMPIFNOTEQ)&&
        x.uses.some(r=>a[r]==="effect1")){
        if(!enqueue(x.jumpTarget,y.jumpTarget))return false;
      }else if(!orderedPretest&&(pair.effects===0&&(x.opcode===Opcode.GETTABLE||x.opcode===Opcode.GETTABLEKS)&&x.a===y.a||
        pair.effects===1&&x.opcode===Opcode.CALL&&x.b!==0&&x.c===2&&x.rawWord===y.rawWord)){
        if(x.constantIndex!==y.constantIndex)return false;
        if(x.opcode===Opcode.CALL){
          matchedEffect=true;
          // A native call may reuse slots above its base. Preserve only
          // equality of matching prior slots, not their old truth or value.
          for(let r=x.a+1;r<base.length;r++){
            a[r]=`call-scratch:${pair.effects}:${r}:${a[r]}`;
            b[r]=`call-scratch:${pair.effects}:${r}:${b[r]}`;
          }
        }
        for(const slot of refs)a[slot]=b[slot]=`cell-after:${pair.effects}:${slot}`;
        a[x.a]=b[y.a]="effect"+pair.effects;
      }else return false;
      if(!enqueue(next(x),next(y)))return false;
    }
    return matchedEffect;
  };
  // The exhausted and zero-trip paths may each own a copy of the same
  // straight-line continuation before reaching a common native address.
  // Check operands, order and arity, not just the common destination.
  const identicalExitOps=new Set([Opcode.NEWTABLE,Opcode.MOVE,Opcode.LOADK,
    Opcode.LOADKX,Opcode.LOADN,Opcode.LOADNIL,Opcode.CALL,Opcode.GETGLOBAL,Opcode.GETUPVAL,Opcode.ADD,Opcode.GETTABLEKS]);
  const sameExit=(a:number|undefined,b:number|undefined,allowLength=false):boolean=>{
    for(let n=0;n<16;n++){
      a=through(a); b=through(b);
      if(a===undefined||b===undefined)return false;
      if(a===b)return true;
      const x=get(a),y=get(b);
      if(!x||!y||x.rawWord!==y.rawWord||x.aux!==y.aux||
        x.jumpTarget!==undefined||y.jumpTarget!==undefined||!(identicalExitOps.has(x.opcode)||allowLength&&x.opcode===Opcode.LENGTH)||
        x.call?.argumentCount==="multret"||x.call?.resultCount==="multret")return false;
      a=next(x); b=next(y);
    }
    return false;
  };
  // Distinct loop exits can allocate the same child closure from the
  // same value snapshots. Compare the whole contiguous capture packet.
  // Do not conflate REF captures with closed values or move cell lifetimes.
  const sameValueClosureExit = (a: number | undefined, b: number | undefined): boolean => {
    const left = get(through(a)), right = get(through(b));
    if (left?.opcode !== Opcode.NEWCLOSURE || right?.opcode !== Opcode.NEWCLOSURE ||
        left.rawWord !== right.rawWord) return false;
    const count = prototypes[proto.childProtoIds[left.d] ?? -1]?.numUpvalues;
    if (count === undefined || count > 16) return false;
    let x = next(left), y = next(right);
    for (let i = 0; i < count; i++) {
      const l = get(x), r = get(y);
      if (l?.capture?.type !== CaptureType.VAL || r?.capture?.type !== CaptureType.VAL ||
          l.rawWord !== r.rawWord || targets.has(l.pc) || targets.has(r.pc) ||
          pinned.has(l.pc) || pinned.has(r.pc)) return false;
      x = next(l); y = next(r);
    }
    const join = through(x);
    return join !== undefined && join === through(y) && get(join)?.opcode !== Opcode.CAPTURE;
  };
  const sameTruthExit=(a:number|undefined,b:number|undefined):boolean=>{
    const x=get(through(a)),y=get(through(b));
    if(!x||!y||(x.opcode!==Opcode.JUMPIF&&x.opcode!==Opcode.JUMPIFNOT)||y.opcode!==x.opcode||y.a!==x.a)return false;
    const taken=through(x.jumpTarget),fall=through(next(x));
    return taken!==undefined&&fall!==undefined&&taken===through(y.jumpTarget)&&fall===through(next(y));
  };
  const sameCopiedTruthSetup = (a: number | undefined, b: number | undefined): boolean => {
    const first = get(through(a)), second = get(through(b));
    return first?.opcode === Opcode.MOVE && second?.opcode === Opcode.MOVE &&
      first.rawWord === second.rawWord && !refs.has(first.a) && sameTruthExit(next(first), next(second));
  };
  // A truth selector can choose between exact copies of the same native
  // fill. Compare the fallback as well as the fast path, and stop exactly
  // at the owning latch. No instruction may be moved over the table write.
  const proveExactFastFill = (cold: DecodedInstruction, hot: number, latch: DecodedInstruction): boolean => {
    if ((cold.opcode !== Opcode.JUMPIF && cold.opcode !== Opcode.JUMPIFNOT) ||
        through(cold.jumpTarget) !== hot) return false;
    const packet = (pc: number | undefined) => {
      const fast = get(through(pc));
      const move = fast && get(next(fast)), imp = move && get(next(move));
      const call = imp && get(next(imp)), store = fast && get(through(fast.jumpTarget));
      if (fast?.opcode !== Opcode.FASTCALL1 || move?.opcode !== Opcode.MOVE ||
          imp?.opcode !== Opcode.GETIMPORT || call?.opcode !== Opcode.CALL ||
          call.b !== 2 || call.c !== 2 || imp.a !== call.a ||
          move.a !== call.a + 1 || move.b !== fast.b ||
          fast.jumpTarget !== next(call) || store?.opcode !== Opcode.SETTABLE ||
          store.c !== call.a || through(next(store)) !== latch.pc ||
          [move, imp, call].some(i => targets.has(i.pc)) ||
          [...refs].some(r => r >= call.a)) return;
      return [fast, move, imp, call, store];
    };
    const first = packet(next(cold)), repeated = packet(hot);
    return first !== undefined && repeated !== undefined &&
      first.every((op, i) => op.rawWord === repeated[i]!.rawWord && op.aux === repeated[i]!.aux);
  };
  // The first and repeated trips can also prepare the same method call
  // and arithmetic result at different addresses before one shared store.
  const proveExactMethodFill = (cold: number, hot: number, latch: DecodedInstruction): boolean => {
    const packet = (start: number) => {
      const a = get(through(start)), b = a && get(next(a)), method = b && get(next(b));
      const call = method && get(next(method)), index = call && get(next(call));
      const tail = index && get(through(next(index)));
      if (a?.opcode !== Opcode.MOVE || b?.opcode !== Opcode.MOVE ||
          method?.opcode !== Opcode.NAMECALL || call?.opcode !== Opcode.CALL ||
          call.a !== method.a || call.b !== 4 || call.c !== 2 ||
          a.a !== call.a + 2 || b.a !== call.a + 3 ||
          index?.opcode !== Opcode.SUBK || index.a === call.a ||
          tail?.opcode !== Opcode.SETTABLE || tail.a !== index.a || tail.c !== call.a ||
          through(next(tail)) !== latch.pc || [b, method, call, index].some(i => targets.has(i.pc)) ||
          refs.has(index.a) || [...refs].some(r => r >= call.a)) return;
      return {prefix: [a,b,method,call,index], tail};
    };
    const first = packet(cold), repeated = packet(hot);
    return first !== undefined && repeated !== undefined &&
      first.tail === repeated.tail &&
      first.prefix.every((op, i) => op.rawWord === repeated.prefix[i]!.rawWord && op.aux === repeated.prefix[i]!.aux);
  };
  // Both copies prepare exactly the same method and arguments before
  // the native latch's shared arithmetic/store suffix.
  const proveSharedMethodFill = (cold: number, hot: number, latch: DecodedInstruction): boolean => {
    const packet = (start: number) => {
      const first = get(through(start)), second = first && get(next(first));
      const method = second && get(next(second)), call = method && get(next(method));
      const arithmetic = call && get(through(next(call)));
      const store = arithmetic && get(next(arithmetic));
      if (first?.opcode !== Opcode.MOVE || second?.opcode !== Opcode.MOVE ||
          method?.opcode !== Opcode.NAMECALL || call?.opcode !== Opcode.CALL ||
          call.a !== method.a || call.b !== 4 || call.c !== 2 ||
          first.a !== call.a + 2 || second.a !== call.a + 3 ||
          arithmetic?.opcode !== Opcode.SUBK || arithmetic.a === call.a ||
          store?.opcode !== Opcode.SETTABLE || store.a !== arithmetic.a || store.c !== call.a ||
          through(next(store)) !== latch.pc || [second, method, call].some(i => targets.has(i.pc)) ||
          method.width !== 2 || pinned.has(method.pc+1) || [...refs].some(r => r >= call.a)) return;
      return {prefix:[first,second,method,call], arithmetic};
    };
    const left = packet(cold), right = packet(hot);
    return left !== undefined && right !== undefined && left.arithmetic === right.arithmetic &&
      left.prefix.every((i,n) => i.rawWord === right.prefix[n]!.rawWord && i.aux === right.prefix[n]!.aux);
  };
  const sameReaderExit = (latch: DecodedInstruction, exit: number): boolean => {
    const exhausted = next(latch);
    return exhausted !== undefined && proveCopiedEntry(exhausted, exit, "copied-continuation");
  };
  const cfg=buildControlFlowGraph(proto);
  let dom:ReturnType<typeof computeDominators>|undefined, loops:NaturalLoop[]|undefined;
  for(const {prep,step,signed:adjacent} of preps){
    const signed=step&&cfg.blockOfPc.get(step.pc)===cfg.blockOfPc.get(prep.pc)?adjacent:undefined;
    if(signed!==undefined&&(!Number.isFinite(signed)||(signed>=0&&signed!==1)))continue;
    const cold=next(prep), exit=through(prep.jumpTarget), opener=get(cold);
    if(cold===undefined||exit===undefined||!opener||pinned.has(cold)||targets.has(cold)||
      (opener.width!==1&&(opener.opcode!==Opcode.GETTABLEKS||pinned.has(cold+1)||targets.has(cold+1))))continue;
    const id=cfg.blockOfPc.get(cold), block=id===undefined?undefined:cfg.blocks[id];
    if(!block||block.startPc!==cold||block.predecessors.length!==1||block.predecessors[0]!==cfg.blockOfPc.get(prep.pc))continue;
    const methodOpener=opener.opcode===Opcode.JUMPIF||opener.opcode===Opcode.JUMPIFNOT;
    const methodExit=(i:DecodedInstruction)=>signed===1&&methodOpener&&opener.jumpTarget===i.jumpTarget&&sameExit(next(i),exit,true);
    const copiedFillExit=(i:DecodedInstruction)=>methodOpener&&opener.jumpTarget===i.jumpTarget&&sameExit(next(i),exit);
    const matching=latches.filter(i=>i.a===prep.a&&(through(next(i))===exit||methodExit(i)||copiedFillExit(i)||signed===1&&(sameExit(next(i),exit)||sameTruthExit(next(i),exit)||sameReaderExit(i,exit)||sameValueClosureExit(next(i),exit)||sameCopiedTruthSetup(next(i),exit))));
    if(matching.length!==1)continue;
    const latch=matching[0]!, hot=latch.jumpTarget;
    if(hot===undefined||hot===cold||hot===exit||!get(hot)||pinned.has(hot))continue;
    const hotBlock=cfg.blockOfPc.get(hot), latchBlock=cfg.blockOfPc.get(latch.pc);
    if(hotBlock===undefined||latchBlock===undefined||hotBlock===latchBlock)continue;
    dom??=computeDominators(cfg);
    if(dom.dominates(hotBlock,latchBlock))continue;
    let captured:Captured|undefined;
    const copiedExit=through(next(latch))!==exit;
    const prepBlock=cfg.blockOfPc.get(prep.pc);
    const sharedMethod = signed===1&&copiedExit&&sameExit(next(latch),exit)&&proveSharedMethodFill(cold,hot,latch);
    if(copiedExit&&(prepBlock===undefined||!dom.dominates(prepBlock,latchBlock)||
      pinned.has(prep.pc)||!sharedMethod&&[prep.a,prep.a+1,prep.a+2].some(r=>refs.has(r))))continue;
    // FORNPREP has already validated or converted all three control
    // slots when entering its body. Lua numbers are always truthy.
    const nativeControlGuard=opener.opcode===Opcode.JUMPIF&&
      opener.a>=prep.a&&opener.a<=prep.a+2&&opener.jumpTarget===hot&&
      prepBlock!==undefined&&dom.dominates(prepBlock,latchBlock);
    const exactFill = prepBlock !== undefined && !pinned.has(prep.pc) &&
      dom.dominates(prepBlock, latchBlock) &&
      ((!copiedExit || sameValueClosureExit(next(latch), exit)) && proveExactFastFill(opener, hot, latch) ||
        !copiedExit && proveExactMethodFill(cold, hot, latch));
    const nativeMethodEntry = (!copiedExit||methodExit(latch)) && methodOpener && opener.jumpTarget===hot &&
      prepBlock!==undefined && !pinned.has(prep.pc) && dom.dominates(prepBlock,latchBlock) &&
      proveCopiedEntry(cold,hot,"native-method-entry",prep.a);
    const fixedFill=methodOpener&&opener.jumpTarget===hot&&
      (!copiedExit||copiedFillExit(latch))&&prepBlock!==undefined&&
      !pinned.has(prep.pc)&&dom.dominates(prepBlock,latchBlock)&&
      proveCopiedEntry(cold,hot,"fixed-fill",prep.a);
    let copiedCall=nativeControlGuard || exactFill || sharedMethod || nativeMethodEntry || fixedFill;
    if(!copiedCall&&signed===undefined){
      if(copiedExit||prepBlock===undefined||pinned.has(prep.pc)||!dom.dominates(prepBlock,latchBlock)||
        !proveCopiedEntry(cold,hot)&&!proveCopiedEntry(cold,hot,"calls")&&
        !proveCopiedEntry(cold,hot,"copied-continuation",prep.a+2)&&
        !proveCopiedEntry(cold,hot,"copied-type-frontier",prep.a+2))continue;
      copiedCall=true;
    }else if(!copiedCall&&signed!==undefined&&signed>0&&!copiedExit){
      const close=ops[index.get(latch.pc)!-1];
      if(close?.opcode===Opcode.CLOSEUPVALS&&cfg.blockOfPc.get(close.pc)===latchBlock&&prepBlock!==undefined){
        loops??=findNaturalLoops(cfg,dom);
        if(loops.some(l=>l.kind==="generic-for"&&l.blocks.includes(prepBlock)&&l.blocks.includes(hotBlock)&&l.blocks.includes(latchBlock)))
          captured={counter:prep.a+2,close};
      }
      if(!captured){
        if(prepBlock===undefined||pinned.has(prep.pc)||!dom.dominates(prepBlock,latchBlock)||
          !proveCopiedEntry(cold,hot,"compare")&&!proveCopiedEntry(cold,hot,"reader")&&!proveCopiedEntry(cold,hot)&&!proveCopiedEntry(cold,hot,"calls")&&!proveCopiedEntry(cold,hot,"copied-continuation",prep.a+1)&&
          !proveCopiedEntry(cold,hot,"duplicated-upvalue-reader",prep.a+1)&&
          !proveCopiedEntry(cold,hot,"copied-type-frontier"))continue;
        copiedCall=true;
      }
    }
    if(!copiedCall&&!prove(cold,hot,captured,copiedExit)&&
      !(signed===1&&copiedExit&&(sameTruthExit(next(latch),exit)&&proveCopiedEntry(cold,hot,"pretest")||
        (sameExit(next(latch),exit)||sameReaderExit(latch,exit))&&proveCopiedEntry(cold,hot,"copied-continuation",prep.a+1)||
        sameExit(next(latch),exit)&&proveCopiedEntry(cold,hot,"copied-type-frontier")||
        sameCopiedTruthSetup(next(latch),exit)&&proveCopiedEntry(cold,hot,"paired-native-exit"))))continue;
    const delta=hot-cold-1;
    if(delta<-32768||delta>32767)continue;
    const code=proto.code.slice();code[cold]=encodeAd(Opcode.JUMP,0,delta);
    if(opener.width===2)code[cold+1]=0; // replace the lookup AUX with an unreachable NOP
    if(copiedExit){
      const exhausted=next(latch);
      if(exhausted===undefined)continue;
      const offset=exhausted-prep.pc-1;
      if(offset< -32768||offset>32767)continue;
      code[prep.pc]=encodeAd(Opcode.FORNPREP,prep.a,offset);
      // A shared exhaustion adapter may still select between duplicate
      // reader packets. Use the fallthrough only if it is equivalent for
      // every incoming truth value, not just for the step's numeric slot.
      const chooser = get(through(exhausted));
      if (chooser && (chooser.opcode === Opcode.JUMPIF || chooser.opcode === Opcode.JUMPIFNOT)) {
        const linear = next(chooser);
        if (linear !== undefined && proveCopiedEntry(chooser.pc, linear, "copied-continuation")) {
          code[chooser.pc] = encodeAd(Opcode.JUMP, 0, linear - chooser.pc - 1);
        }
      }
    }
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const op of instructions)op.originalPc=get(op.pc)?.originalPc??(index.has(op.pc)?op.pc:undefined);
    return {...proto,code,instructions};
  }
  return proto;
}
