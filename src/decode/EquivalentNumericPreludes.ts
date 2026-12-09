import {shareMirroredScalarLiteral} from "./MirroredScalarLiteral.js";
import {shareOpenVarargInputs} from "./SharedOpenVarargInputs.js";
import {findCyclicBlocks} from "../cfg/Cycles.js";
import {computePostDominators} from "../cfg/Dominators.js";
import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

const arithmetic = new Set([Opcode.ADD,Opcode.ADDK,Opcode.SUB,Opcode.SUBK,Opcode.SUBRK,Opcode.MUL,Opcode.MULK]);
const killers = new Set([...arithmetic,Opcode.MOVE,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,
  Opcode.LOADB,Opcode.LOADNIL,Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.GETTABLE,Opcode.GETTABLEN,Opcode.GETTABLEKS,Opcode.LENGTH]);
const typedFast = new Set([Opcode.FASTCALL1,Opcode.FASTCALL2,Opcode.FASTCALL2K,Opcode.FASTCALL3]);
const deadOps = new Set([...killers,...typedFast,Opcode.FASTCALL,Opcode.FASTPCALL,Opcode.NOP,Opcode.JUMP,Opcode.JUMPBACK,Opcode.JUMPX,
 Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFLE,Opcode.JUMPIFLT,Opcode.JUMPIFNOTLE,Opcode.JUMPIFNOTLT,
 Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,Opcode.JUMPXEQKN,Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.JUMPXEQKS,
 Opcode.FORNPREP,Opcode.FORNLOOP,Opcode.FORGPREP,Opcode.FORGPREP_INEXT,Opcode.FORGPREP_NEXT,Opcode.FORGLOOP,Opcode.CALL,Opcode.CALLFB,Opcode.RETURN,Opcode.SETLIST,
 Opcode.SETTABLE,Opcode.SETTABLEN,Opcode.SETTABLEKS,Opcode.GETVARARGS,Opcode.MOD,Opcode.MODK,
 Opcode.DIVRK,Opcode.NEWCLOSURE,Opcode.DUPCLOSURE,Opcode.CAPTURE,Opcode.CLOSEUPVALS,Opcode.NEWTABLE,Opcode.DUPTABLE,Opcode.LENGTH,Opcode.CONCAT]);
const truthJump = (i:DecodedInstruction) => i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT;
const numericKey = (value:number) => "n:"+(Object.is(value,-0)?"-0":String(value));

/** Match the complete ordered trace of both initial loop adapters. Ignore a
 * different scratch only if all feasible following paths kill it before use. */
export function joinEquivalentNumericPreludes(proto:Prototype):Prototype {
 proto=shareMirroredScalarLiteral(shareOpenVarargInputs(proto));
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>2000||
    !ops.some((i,n)=>i.opcode===Opcode.JUMPBACK||(i.opcode===Opcode.FORNPREP&&ops[n+1]&&truthJump(ops[n+1]!))))return proto;
 const cfg=buildControlFlowGraph(proto);
 let postdom:ReturnType<typeof computePostDominators>|undefined;
 let cyclic:ReadonlySet<number>|undefined;
 const byPc=new Map(ops.map((o,n)=>[o.pc,n]));
 const at=(pc:number|undefined)=>pc===undefined?undefined:ops[byPc.get(pc)??-1];
 const next=(i:DecodedInstruction)=>at(i.pc+i.width)?.pc;
 const refs=new Set(ops.flatMap(i=>i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
 const pinned=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||
   i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget] as const]:[]);
 const covered=(i:DecodedInstruction)=>pinned.some(([lo,hi])=>lo<=i.pc&&i.pc<=hi);
 const allowed=(i:DecodedInstruction)=>{
  if(covered(i)||(i.opcode!==Opcode.MOVE&&i.opcode!==Opcode.GETTABLE&&i.opcode!==Opcode.GETTABLEN&&i.uses.some(r=>refs.has(r)))||i.defs.some(r=>refs.has(r)))return false;
  return truthJump(i)||i.opcode===Opcode.JUMPIFNOTLT||i.opcode===Opcode.JUMPX||i.opcode===Opcode.NOP||i.opcode===Opcode.JUMP||i.opcode===Opcode.MOVE||
   i.opcode===Opcode.LOADN||i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX||
   i.opcode===Opcode.ADD||i.opcode===Opcode.LENGTH||i.opcode===Opcode.SUBK||i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEN||i.opcode===Opcode.GETIMPORT;
 };
 const bound=(pc:number,lower:number,limit:number)=>{
  const found=new Set<number>(), todo=[pc];
  while(todo.length&&found.size<36){
   const a=todo.shift()!; if(found.has(a)||a<lower||a>=limit)continue;
   const i=at(a); if(!i)continue;
   found.add(a);
   if(!allowed(i))continue;
   for(const step of successors(i,next(i)))todo.push(step);
  }
  return found;
 };
 type Frontier={regs:string[];trace:string[];truth:Map<string,boolean>};
 const prefixes=new Map<string,number>();
 const effectName=(trace:string[])=>{
  const key=JSON.stringify(trace);
  let id=prefixes.get(key);
  if(id===undefined){id=prefixes.size;prefixes.set(key,id);}
  return "e:"+id;
 };
 const initial=Array.from({length:proto.maxStackSize},(_,i)=>"r:"+i);
 const explore=(start:number,lower:number,end:number,counter:number|undefined,guarded:boolean):Frontier[]|undefined=>{
  const startRegs=initial.slice();if(counter!==undefined)startRegs[counter]="q:"+counter;
  const variants:Frontier[]=[];
  const work:[number,string[],string[],Map<string,boolean>,Set<number>][]=[[start,startRegs,[],new Map(),new Set()]];
  let budget=guarded?512:144;
  while(work.length){
   if(--budget<0||variants.length>(guarded?32:16))return;
   const [pc,before,trace,truth,seen]=work.pop()!;
   if(pc===end){variants.push({regs:before,trace,truth});continue;}
   if(pc<lower||pc>end||seen.has(pc))return;
   const path=new Set(seen);path.add(pc);
   const o=at(pc);if(!o||!allowed(o))return;
   // A first table lookup may read a captured reference, matching the
   // same initial value before any earlier observable operation can change it.
   if((o.opcode===Opcode.GETTABLE||o.opcode===Opcode.GETTABLEN)&&
      o.uses.some(r=>refs.has(r))&&trace.length!==0)return;
   const regs=before.slice(); let effects=trace;
   const fall=next(o);
   if(truthJump(o)||o.opcode===Opcode.JUMPIFNOTLT){
    const left=regs[o.a],right=regs[o.aux??-1]; if(left===undefined)return;
    const numeric=(v:string|undefined)=>v!==undefined&&(v.startsWith("n:")||v.startsWith("q:"));
    let value=left,known:boolean|undefined;
    if(o.opcode===Opcode.JUMPIFNOTLT){
     if(!numeric(left)||!numeric(right))return;
     value="k:"+JSON.stringify([left,right]);
     known=left.startsWith("n:")&&right!.startsWith("n:")?Number(left.slice(2))<Number(right!.slice(2)):truth.get(value);
    }else known=numeric(left)?true:truth.get(value);
    for(const v of known===undefined?[false,true]:[known]){
     const t=new Map(truth);t.set(value,v);
     const dest=v===(o.opcode===Opcode.JUMPIF)?o.jumpTarget:fall;
     if(dest===undefined)return;
     work.push([dest,regs,trace,t,path]);
    }
    continue;
   }
   if(o.opcode===Opcode.MOVE){
    if(refs.has(o.b)&&trace.length!==0)return;
    regs[o.a]=regs[o.b]!;
   }
   else if(o.opcode===Opcode.LOADN)regs[o.a]=numericKey(o.d);
   else if(o.opcode===Opcode.LOADK||o.opcode===Opcode.LOADKX){
    const val=proto.constants[o.constantIndex??-1];
    if(val?.kind!=="number"||!Number.isFinite(val.value))return;
    regs[o.a]=numericKey(val.value);
   } else if(o.opcode===Opcode.JUMPX){
    // Polling edges match only when the same actual source poll executes.
    effects=[...trace,JSON.stringify(["poll",o.pc])];
   } else if(o.opcode===Opcode.GETIMPORT){
    if(o.constantIndex===undefined||o.aux===undefined||proto.constants[o.constantIndex]?.kind!=="import")return;
    effects=[...trace,JSON.stringify([o.opcode,o.constantIndex,o.aux])];
    regs[o.a]=effectName(effects);
   } else if(o.opcode===Opcode.ADD||o.opcode===Opcode.LENGTH||o.opcode===Opcode.SUBK||o.opcode===Opcode.GETTABLE||o.opcode===Opcode.GETTABLEN){
    const k=proto.constants[o.c];
    if(o.opcode===Opcode.SUBK&&(k?.kind!=="number"||!Number.isFinite(k.value)))return;
    const operand=o.opcode===Opcode.SUBK?numericKey(k?.kind==="number"?k.value:NaN):
     o.opcode===Opcode.GETTABLEN?"field:"+(o.c+1):o.opcode===Opcode.LENGTH?"none":regs[o.c];
    effects=[...trace,JSON.stringify([o.opcode,regs[o.b],operand])];
    regs[o.a]=effectName(effects);
   }
   const dest=o.opcode===Opcode.JUMP||o.opcode===Opcode.JUMPX?o.jumpTarget:fall;
   if(dest===undefined)return;
   work.push([dest,regs,effects,truth,path]);
  }
  return variants.length?variants:undefined;
 };
 const guardRegisters=new Set(ops.filter(truthJump).map(i=>i.a));
 // Forget truth about registers that cannot feed a branch, even via MOVE.
 // This keeps an otherwise bounded proof from multiplying useless states.
 for(let changed=true;changed;){
  changed=false;
  for(const op of ops)if(op.opcode===Opcode.MOVE&&guardRegisters.has(op.a)&&!guardRegisters.has(op.b)){
   guardRegisters.add(op.b);changed=true;
  }
 }
 // A generic native fast call and its ordinary fallback consume the
 // same explicit open-result producer. Prove the actual single import
 // shim; never infer the VM top through an arbitrary fallback setup.
 const genericOpenProducer=(fast:DecodedInstruction|undefined,call:DecodedInstruction)=>{
  if(fast?.opcode!==Opcode.FASTCALL||call.opcode!==Opcode.CALL||call.call?.argumentCount!=="multret"||
     fast.jumpTarget!==call.pc+call.width)return;
  const setup=at(next(fast)), producer=ops[(byPc.get(fast.pc)??0)-1];
  if(!producer||producer.call?.resultCount!=="multret"||setup?.opcode!==Opcode.GETIMPORT||
     setup.a!==call.a||next(setup)!==call.pc||producer.a<call.a+1)return;
  const owner=cfg.blockOfPc.get(call.pc);
  if(owner===undefined||[producer.pc,fast.pc,setup.pc].some(pc=>cfg.blockOfPc.get(pc)!==owner)||
     ops.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>producer.pc&&i.jumpTarget<=call.pc))return;
  return producer;
 };
 const deadCache=new Map<string,boolean>();
 const deadAfter=(start:number,reg:number):boolean=>{
  const key=start+":"+reg;
  if(deadCache.has(key))return deadCache.get(key)!;
  const prove=()=>{
   if(refs.has(reg))return false;
   const visited=new Map<number,Map<number,boolean>[]>(), todo:[number,Map<number,boolean>][]=[[start,new Map()]];
   const covers=(a:Map<number,boolean>,b:Map<number,boolean>)=>[...a].every(([r,v])=>b.get(r)===v);
   let budget=240;
   while(todo.length){
    const [pc,incoming]=todo.pop()!, o=at(pc);
    if(!o)return false;
    const previous=visited.get(pc)??[];
    // A previously explored consistent state with fewer facts covers this one.
    if(previous.some(other=>covers(other,incoming)))continue;
    if(--budget<0)return false;
    visited.set(pc,[...previous.filter(other=>!covers(incoming,other)),incoming]);
    if(!deadOps.has(o.opcode)||o.uses.includes(reg))return false;
    const open=o.call?.argumentCount==="multret"?o.a+1:
      o.opcode===Opcode.SETLIST&&o.c===0?o.b:o.opcode===Opcode.RETURN&&o.b===0?o.a:undefined;
    if(open!==undefined&&reg>=open){
     let n=(byPc.get(pc)??0)-1, ignored=0;
     // Closing captured cells does not change the VM top. The watched
     // scratch is already proved uncaptured; preserve the actual close.
     // The subsequent packet check also requires the same CFG block
     // and forbids a foreign entry after the true producer.
     let close=false;
     while(ignored<4&&(ops[n]?.opcode===Opcode.NOP||
       o.opcode===Opcode.RETURN&&!close&&ops[n]?.opcode===Opcode.CLOSEUPVALS)){
      close ||= ops[n]?.opcode===Opcode.CLOSEUPVALS;n--;ignored++;
     }
     const prev=genericOpenProducer(ops[n-1],o)??ops[n];
     if(!prev||cfg.blockOfPc.get(prev.pc)!==cfg.blockOfPc.get(pc)||prev.a<open||prev.a>reg||
        (prev.call?.resultCount!=="multret"&&(prev.opcode!==Opcode.GETVARARGS||prev.b!==0)))return false;
     // A protected-call join may start with NOPs. Do not accept a
     // separate entry that could bring an unrelated open pack.
     if(ignored&&ops.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>prev.pc&&i.jumpTarget<=pc&&
        !(i.opcode===Opcode.FASTPCALL&&i.pc<prev.pc&&i.jumpTarget===prev.pc+prev.width)))return false;
    }
    if(o.opcode===Opcode.RETURN||(killers.has(o.opcode)&&o.a===reg&&o.defs.length===1&&o.defs[0]===reg))continue;
    const out=o.opcode===Opcode.CONCAT?new Map<number,boolean>():new Map(incoming);
    for(const d of o.defs)out.delete(d);
    const forgetOpen=(producer:DecodedInstruction,state:Map<number,boolean>)=>{
     if(producer.call?.resultCount==="multret"||producer.opcode===Opcode.GETVARARGS&&producer.b===0)
      for(const r of state.keys())if(r>=producer.a)state.delete(r);
    };
    forgetOpen(o,out);
    if(!refs.has(o.a)&&guardRegisters.has(o.a)){
     if(o.opcode===Opcode.MOVE&&!refs.has(o.b)&&incoming.has(o.b))out.set(o.a,incoming.get(o.b)!);
     else if(o.opcode===Opcode.LOADN||o.opcode===Opcode.LOADB||o.opcode===Opcode.LOADNIL)
      out.set(o.a,o.opcode===Opcode.LOADN||o.opcode===Opcode.LOADB&&o.b!==0);
    }
    const fall=next(o);
    if(isFastCall(o.opcode)){
     const target=o.jumpTarget, callIndex=target===undefined?undefined:byPc.get(target);
     const call=callIndex===undefined?undefined:ops[callIndex-1];
     const protectedCall=o.opcode===Opcode.FASTPCALL;
     const generic=o.opcode===Opcode.FASTCALL;
     if((!typedFast.has(o.opcode)&&!protectedCall&&!generic)||target===undefined||!call?.call||fall===undefined)return false;
     if(generic){
      const producer=genericOpenProducer(o,call);
      if(!producer||call.uses.includes(reg)||reg>=call.a+1&&reg<producer.a)return false;
     }
     const optimistic=new Map(out);
     if(protectedCall){
      // The success edge consumes the fallback CALL's argument window without
      // executing its setup, and can move values inside that window.
      if(o.a>1||call.opcode!==Opcode.CALL||o.pc>=call.pc||call.uses.includes(reg)||
         call.call.argumentCount==="multret"&&reg>=call.call.argumentBase)return false;
      for(const r of optimistic.keys())if(r>=call.a)optimistic.delete(r);
     }
     for(const r of call.defs)optimistic.delete(r);
     forgetOpen(call,optimistic);
     todo.push([target,optimistic],[fall,out]); continue;
    }
    if(truthJump(o)){
     const known=refs.has(o.a)?undefined:incoming.get(o.a);
     for(const v of known===undefined?[false,true]:[known]){
      const t=new Map(out);
      if(!refs.has(o.a))t.set(o.a,v);
      const dest=v===(o.opcode===Opcode.JUMPIF)?o.jumpTarget:fall;
      if(dest===undefined)return false;
      todo.push([dest,t]);
     }
     continue;
    }
    for(const dest of successors(o,fall))todo.push([dest,out]);
   }
   return true;
  };
  const result=prove();deadCache.set(key,result);return result;
 };
 // Compare two copies of a pure numeric parity decision. Stop at
 // the identical physical body on each outcome; captured writes and
 // other effects stay in those original bodies.
 const splitParity=(from:number,end:number,index:number,headWord:number,boundaries:Set<number>,lower:number)=>{
  type Route={pc:number; registers:string[]; facts:Map<string,boolean>};
  const result:Route[]=[], origin=initial.slice();
  origin[index]="num:index";
  const work:[number,string[],Map<string,boolean>,Set<number>][]=[[from,origin,new Map(),new Set()]];
  let fuel=96;
  while(work.length){
   const [pc,old,facts,seen]=work.pop()!;
   if(--fuel<0||result.length>8||seen.has(pc)||pc<lower||pc>end)return;
   const op=at(pc); if(!op||covered(op))return;
   if(boundaries.has(pc)){result.push({pc,registers:old,facts});continue;}
   if(![Opcode.MODK,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.MOVE,
        Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ].includes(op.opcode)){
    return;
   }
   const advance=next(op), registers=old.slice(), trace=new Set(seen).add(pc);
   if(op.defs.some(r=>refs.has(r))||op.uses.some(r=>refs.has(r)))return;
   if(op.opcode===Opcode.MODK){
    const k=proto.constants[op.c];
    if(op.rawWord!==headWord||op.b!==index||k?.kind!=="number"||!Number.isFinite(k.value)||k.value===0)return;
    registers[op.a]="num:mod";
   }else if(op.opcode===Opcode.LOADN||op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX){
    const k=op.opcode===Opcode.LOADN?op.d:proto.constants[op.constantIndex??-1];
    const n=typeof k==="number"?k:k?.kind==="number"?k.value:undefined;
    if(n===undefined||!Number.isFinite(n))return;
    registers[op.a]=numericKey(n);
   }else if(op.opcode===Opcode.MOVE){
    registers[op.a]=registers[op.b]!;
   }else if(truthJump(op)||op.opcode===Opcode.JUMPIFEQ||op.opcode===Opcode.JUMPIFNOTEQ){
    const left=registers[op.a];
    if(left===undefined||advance===undefined||op.jumpTarget===undefined)return;
    let key=left, known:boolean|undefined;
    const truth=truthJump(op);
    if(truth){
     if(left.startsWith("n:")||left.startsWith("num:"))known=true;
    }else{
     const right=registers[op.aux??-1];
     if(!right||![left,right].every(v=>v.startsWith("n:")||v.startsWith("num:")))return;
     key="eq:"+JSON.stringify([left,right].sort());
     if(left.startsWith("n:")&&right.startsWith("n:"))known=Number(left.slice(2))===Number(right.slice(2));
    }
    known??=facts.get(key);
    for(const yes of known===undefined?[true,false]:[known]){
     const dest=yes===(op.opcode===Opcode.JUMPIF||op.opcode===Opcode.JUMPIFEQ)?op.jumpTarget:advance;
     work.push([dest,registers,new Map(facts).set(key,yes),trace]);
    }
    continue;
   }
   const dest=op.opcode===Opcode.JUMP?op.jumpTarget:advance;
   if(dest===undefined)return;
   work.push([dest,registers,facts,trace]);
  }
  return result.length?result:undefined;
 };
 let code:Uint32Array|undefined;
 findPrep: for(const [n,prep] of ops.entries()){
  const numeric=prep.opcode===Opcode.FORNPREP;
  const test=numeric?ops[n+1]:prep;
  if(!test||!truthJump(test)||covered(test))continue;
  const entry=cfg.blocks[cfg.blockOfPc.get(test.pc)??-1];
  if(!entry||entry.unreachable||entry.instructions.at(-1)!==test)continue;
  if(numeric&&(entry.instructions.length!==1||entry.predecessors.length!==1||
     cfg.blocks[entry.predecessors[0]!]!.instructions.at(-1)!==prep))continue;
  const a=next(test),b=test.jumpTarget;
  if(a===undefined||b===undefined||a===b||b<=test.pc)continue;
  const latches=ops.slice(n+1,n+180).filter(i=>(numeric?i.opcode===Opcode.FORNLOOP&&i.a===prep.a:i.opcode===Opcode.JUMPBACK)&&
   (i.jumpTarget===a||i.jumpTarget===b)&&!cfg.blocks[cfg.blockOfPc.get(i.pc)??-1]?.unreachable);
  if(latches.length!==1)continue;
  if(!numeric){
   cyclic??=findCyclicBlocks(cfg);
   if(cyclic.has(entry.id))continue;
  }
  const latch=latches[0]!, target=latch.jumpTarget!, limit=latch.pc+1;
  if(numeric){
   const first=at(a),second=at(b);
   if(first?.opcode===Opcode.MODK&&second?.opcode===Opcode.MODK&&first.rawWord===second.rawWord&&
      first.b===prep.a+2&&limit-Math.min(a,b)<=80){
    const canonical=at(target)!;
    const literal=at(next(canonical)), cond=literal&&at(next(literal)), route=cond&&at(next(cond));
    const exits=new Set<number>();
    if(cond&&(cond.opcode===Opcode.JUMPIFEQ||cond.opcode===Opcode.JUMPIFNOTEQ)&&
      cond.jumpTarget!==undefined&&route?.opcode===Opcode.JUMP&&route.jumpTarget!==undefined){
     exits.add(cond.jumpTarget);exits.add(route.jumpTarget);
    }
    const p=splitParity(a,latch.pc,prep.a+2,first.rawWord,exits,Math.min(a,b)),q=splitParity(b,latch.pc,prep.a+2,first.rawWord,exits,Math.min(a,b));
    if(exits.size===2&&p&&q&&new Set(p.map(x=>x.pc)).size===2&&new Set(q.map(x=>x.pc)).size===2){
     const consistent=(u:typeof p[number],v:typeof q[number])=>[...u.facts].every(([k,x])=>!v.facts.has(k)||v.facts.get(k)===x);
     const pairs=p.flatMap(u=>q.filter(v=>consistent(u,v)).map(v=>[u,v] as const));
     const same=pairs.length&&p.every(u=>pairs.some(([x])=>u===x))&&q.every(u=>pairs.some(([,y])=>u===y))&&
       pairs.every(([u,v])=>u.pc===v.pc&&u.registers.every((x,r)=>x===v.registers[r]||deadAfter(u.pc,r)));
     const offset=target-test.pc-1;
     if(same&&offset>=0&&offset<=32767){
      code??=proto.code.slice();code[test.pc]=encodeAd(Opcode.JUMP,0,offset);break findPrep;
     }
    }
   }
  }
  // Both copies can reach two different shared continuations: a
  // guarded continue at the native latch and the actual closure body.
  // Compare that whole primitive multiply/copy prefix and prove scratch
  // dead on *both* continuations before choosing the canonical route.
  if(numeric){
   const canonical=at(target), peeled=at(target===a?b:a);
   const move=peeled&&at(next(peeled)), also=move&&at(next(move)), check=canonical&&at(next(canonical));
   const ordinary=(pc:number|undefined)=>{
    const seen=new Set<number>();
    while(pc!==undefined&&seen.size<4&&!seen.has(pc)){
     seen.add(pc);
     const i=at(pc);
     if(i?.opcode!==Opcode.JUMP||covered(i))return pc;
     pc=i.jumpTarget;
    }
   };
   if(canonical?.opcode===Opcode.MULK&&peeled?.opcode===Opcode.MULK&&move?.opcode===Opcode.MOVE&&
      also?.opcode===Opcode.JUMPXEQKN&&check?.opcode===Opcode.JUMPXEQKN&&
      [canonical,peeled,move,also,check].every(i=>!covered(i))&&
      canonical.b===prep.a+2&&peeled.b===canonical.b&&peeled.c===canonical.c&&
      proto.constants[canonical.c]?.kind==="number"&&
      move.a===canonical.a&&move.b===peeled.a&&peeled.a!==canonical.a&&
      ![canonical.a,peeled.a].some(r=>r>=prep.a&&r<=prep.a+2||refs.has(r))&&
      also.a===prep.a+2&&check.a===also.a&&check.aux===also.aux&&
      check.jumpTarget===latch.pc&&also.jumpTarget===latch.pc){
    const continuation=ordinary(next(check)), other=ordinary(next(also));
    const offset=target-test.pc-1;
    if(continuation!==undefined&&continuation===other&&offset>=0&&offset<=32767&&
       deadAfter(latch.pc,peeled.a)&&deadAfter(continuation,peeled.a)){
     code??=proto.code.slice();code[test.pc]=encodeAd(Opcode.JUMP,0,offset);
     break findPrep;
    }
   }
  }
  const lower=Math.min(a,b);
  const x=bound(a,lower,limit),y=bound(b,lower,limit);
  postdom??=computePostDominators(cfg);
  const preferred=cfg.blocks[postdom.ipdom[entry.id]??-1]?.startPc;
  const frontiers=[...x].filter(pc=>pc!==a&&pc!==b&&y.has(pc)).sort((a,b)=>{
   if(a===preferred)return -1;
   if(b===preferred)return 1;
   return a-b;
  }).slice(0,4);
  for(const frontier of frontiers){
   // Leave repeat entries at open call boundaries to the existing
   // VM-top-aware repeat passes. Numeric entry already has its own gate.
   const call=at(frontier)?.call;
   if(!numeric&&(call?.argumentCount==="multret"||call?.resultCount==="multret"))continue;
   const guarded=[...x,...y].some(pc=>pc<frontier&&at(pc)?.opcode===Opcode.JUMPIFNOTLT);
   const one=explore(a,lower,frontier,numeric?prep.a+2:undefined,guarded),two=explore(b,lower,frontier,numeric?prep.a+2:undefined,guarded);
   if(!one||!two)continue;
   const compatible=(left:Frontier,right:Frontier)=>[...left.truth].every(([k,v])=>!right.truth.has(k)||right.truth.get(k)===v);
   const match=(left:Frontier,right:Frontier)=>left.trace.length===right.trace.length&&
    left.trace.every((e,n)=>e===right.trace[n])&&
    left.regs.every((v,r)=>v===right.regs[r]||deadAfter(frontier,r));
   const pairs=one.flatMap(left=>two.filter(right=>compatible(left,right)).map(right=>[left,right] as const));
   if(!one.every(k=>pairs.some(([l])=>l===k))||!two.every(k=>pairs.some(([,r])=>r===k))||
      !pairs.every(([l,r])=>match(l,r)))continue;
   const off=target-test.pc-1;
   if(off<0||off>32767)continue;
   code??=proto.code.slice();code[test.pc]=encodeAd(Opcode.JUMP,0,off);
   // Later proofs must not rely on a path changed by an earlier proof.
   break findPrep;
  }
 }
 if(!code)return proto;
 const instructions=decodeCodeStream(code,proto.constants.length);
 for(const [n,i] of instructions.entries())i.originalPc=ops[n]!.originalPc??i.pc;
 return {...proto,code,instructions};
}
