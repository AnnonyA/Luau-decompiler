import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { successors } from "./InstructionEdges.js";
import { CaptureType, encodeAbc, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truthJump=(op:Opcode)=>op===Opcode.JUMPIF||op===Opcode.JUMPIFNOT;
type State={pc:number; value:string[]; truth:Map<string,boolean>; effects:string[]; seen:Set<number>};

/** Keep FORNPREP and its physical step; share a peeled table prefix only
 * when both entry paths do the same allocation and ordered fresh-table writes. */
export function sharePeeledTableTripEntry(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>1200||!ops.some(i=>i.opcode===Opcode.FORNPREP))return proto;
  const at=new Map(ops.map(i=>[i.pc,i]));
  const pins=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?
    [[i.pc,i.jumpTarget] as const]:[]);
  const pinned=(pc:number)=>pins.some(([a,b])=>a<=pc&&pc<=b);
  const refs=new Set(ops.filter(i=>i.capture?.type===CaptureType.REF).map(i=>i.capture!.source));
  const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const initial=Array.from({length:proto.maxStackSize},(_,r)=>`R${r}`);
  const key=(i:DecodedInstruction)=>i.opcode===Opcode.LOADN?`number:${i.d}`:
    i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX?`constant:${i.constantIndex}`:undefined;
  const known=(i:DecodedInstruction)=>{
    if(i.opcode===Opcode.LOADN||i.opcode===Opcode.NEWTABLE)return true;
    if(i.opcode===Opcode.LOADB)return i.b!==0;
    if(i.opcode===Opcode.LOADNIL)return false;
    const k=i.constantIndex===undefined?undefined:proto.constants[i.constantIndex];
    return k?.kind==="nil"?false:k?.kind==="boolean"?k.value:
      k?.kind==="number"||k?.kind==="string"||k?.kind==="vector"?true:undefined;
  };
  const dead=(start:number,slot:number)=>{
    if(refs.has(slot))return false;
    const todo:Array<[number,Map<number,boolean>]>=[[start,new Map()]], seen=new Set<string>();
    while(todo.length){
      const [pc,fact]=todo.pop()!,sig=`${pc}:${JSON.stringify([...fact].sort(([a],[b])=>a-b))}`;
      if(seen.has(sig))continue;
      const i=at.get(pc);
      if(!i||seen.size>450||fact.size>14||pinned(pc)||isFastCall(i.opcode)||i.opcode===Opcode.NATIVECALL)return false;
      seen.add(sig);
      const {opcode,a,b,c}=i, next=at.get(pc+i.width)?.pc;
      if(i.uses.includes(slot)||i.capture?.type!==CaptureType.UPVAL&&i.capture?.source===slot||
         (i.call?.argumentCount==="multret"||opcode===Opcode.RETURN&&b===0)&&slot>=a||
         opcode===Opcode.SETLIST&&c===0&&slot>=b)return false;
      if(a===slot&&(key(i)!==undefined||opcode===Opcode.MOVE||opcode===Opcode.NEWTABLE||opcode===Opcode.LOADB||
         opcode===Opcode.LOADNIL||opcode===Opcode.GETIMPORT||opcode===Opcode.GETGLOBAL||opcode===Opcode.DUPCLOSURE))continue;
      const out=new Map(fact);
      for(const d of i.defs)out.delete(d);
      if(i.call?.resultCount==="multret"||opcode===Opcode.GETVARARGS&&b===0)
        for(const d of out.keys())if(d>=a)out.delete(d);
      const k=opcode===Opcode.MOVE?fact.get(b):key(i)!==undefined||opcode===Opcode.LOADB||opcode===Opcode.LOADNIL?known(i):undefined;
      if(k!==undefined&&!refs.has(a))out.set(a,k);
      if(truthJump(opcode)){
        const test=fact.get(a);
        for(const flag of test===undefined?[false,true]:[test]){
          const pc=flag===(opcode===Opcode.JUMPIF)?i.jumpTarget:next;
          if(pc===undefined)return false;
          const f=new Map(out);
          if(!refs.has(a))f.set(a,flag);
          todo.push([pc,f]);
        }
      } else for(const pc of successors(i,next))todo.push([pc,out]);
    }
    return true;
  };
  for(const prep of ops){
    if(prep.opcode!==Opcode.FORNPREP||prep.jumpTarget===undefined||pinned(prep.pc))continue;
    const first=at.get(prep.pc+prep.width);
    if(first?.opcode!==Opcode.NEWTABLE||pinned(first.pc)||targets.has(first.pc))continue;
    const steps=ops.filter(i=>i.opcode===Opcode.FORNLOOP&&i.a===prep.a&&i.pc>first.pc&&
      i.jumpTarget!==undefined&&i.jumpTarget>i.pc&&i.jumpTarget<prep.jumpTarget!&&i.jumpTarget-i.pc<8);
    if(steps.length!==1)continue;
    const step=steps[0]!, repeat=at.get(step.jumpTarget!)!, exit=at.get(step.pc+step.width);
    if(repeat?.opcode!==Opcode.NEWTABLE||pinned(repeat.pc)||pinned(step.pc)||!exit||
       !(exit.pc===prep.jumpTarget||exit.opcode===Opcode.JUMP&&exit.jumpTarget===prep.jumpTarget))continue;
    const joins=[...new Set(ops.filter(i=>i.pc>=repeat.pc&&i.pc<prep.jumpTarget!&&i.opcode===Opcode.JUMP&&
      i.jumpTarget!==undefined&&i.jumpTarget>first.pc&&i.jumpTarget<=step.pc).map(i=>i.jumpTarget!))];
    if(joins.length!==1)continue;
    const join=joins[0]!;
    const trace=(pc:number):State[]|undefined=>{
      const todo:State[]=[{pc,value:initial,truth:new Map(),effects:[],seen:new Set()}], out:State[]=[];
      let budget=130;
      while(todo.length){
        const p=todo.pop()!;
        if(p.pc===join){out.push(p);continue;}
        const i=at.get(p.pc);
        if(!i||p.pc===step.pc||pinned(p.pc)||p.seen.has(p.pc)||p.effects.length>3||
           i.uses.some(r=>refs.has(r))||i.defs.some(r=>refs.has(r))||--budget<0||out.length>8)return;
        const {opcode,a,b,c}=i, next=i.pc+i.width, seen=new Set(p.seen).add(i.pc);
        if(truthJump(opcode)){
          const v=p.value[a]; if(!v||i.jumpTarget===undefined)return;
          const k=p.truth.get(v);
          for(const flag of k===undefined?[false,true]:[k])todo.push({...p,pc:flag===(opcode===Opcode.JUMPIF)?i.jumpTarget:next,
            truth:new Map(p.truth).set(v,flag),seen});
          continue;
        }
        const value=p.value.slice(), truth=new Map(p.truth), effects=p.effects.slice();
        let dest=next;
        if(opcode===Opcode.JUMP){if(i.jumpTarget===undefined)return;dest=i.jumpTarget;}
        else if(opcode===Opcode.MOVE)value[a]=value[b]!;
        else if(opcode===Opcode.NEWTABLE){
          if(effects.length)return;
          value[a]="fresh";truth.set("fresh",true);effects.push(`table:${b}:${i.aux}`);
        } else if(opcode===Opcode.SETTABLE){
          const field = value[c];
          const literal = field?.startsWith("constant:") ? proto.constants[Number(field.slice(9))] : undefined;
          const safeKey = field?.startsWith("number:") || literal?.kind === "string" ||
            literal?.kind === "number" && !Number.isNaN(literal.value);
          if (value[b] !== "fresh" || !value[a] || value[a] === "fresh" || !safeKey) return;
          effects.push(`write:${value[c]}:${value[a]}`);
        } else if(key(i)!==undefined){
          value[a]=key(i)!;const k=known(i);if(k!==undefined)truth.set(value[a]!,k);
        } else if(opcode!==Opcode.NOP)return;
        if(i.defs.some(r=>r>=prep.a&&r<=prep.a+2))return;
        todo.push({pc:dest,value,truth,effects,seen});
      }
      return out;
    };
    const left=trace(first.pc),right=trace(repeat.pc);
    if(!left?.length||!right?.length)continue;
    const cache=new Map<number,boolean>();
    const safe=(r:number)=>{if(!cache.has(r))cache.set(r,dead(join,r));return cache.get(r)!;};
    let compatible=false;
    if(!left.every(a=>right.every(b=>{
      if([...a.truth].some(([v,k])=>b.truth.has(v)&&b.truth.get(v)!==k))return true;
      compatible=true;
      return a.effects.length>=2&&JSON.stringify(a.effects)===JSON.stringify(b.effects)&&
        a.value.every((v,r)=>v===b.value[r]||safe(r));
    }))||!compatible)continue;
    const offset=repeat.pc-first.pc-1;
    if(offset<0||offset>32767||first.width!==2)continue;
    const code=proto.code.slice();
    code[first.pc]=encodeAd(Opcode.JUMP,0,offset);
    code[first.pc+1]=encodeAbc(Opcode.NOP,0,0,0);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=at.get(i.pc)?.originalPc??i.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** A first-trip selector may choose between two identical private list
 * allocations leading to the same inner iterator. Keep the exact iterator
 * and both native step instructions, and send the first trip to the
 * existing recurrent arm only if its entire allocation packet matches. */
export function shareCopiedListTripEntry(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>1500)return proto;
  const where=new Map(ops.map((i,n)=>[i.pc,n]));
  const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB)?
    [[i.pc,i.jumpTarget] as const]:[]);
  const pinned=(i:DecodedInstruction)=>windows.some(([a,b])=>a<=i.pc&&i.pc<=b);
  const tableOps=(idx:number, base:number)=>{
    const p=ops.slice(idx,idx+5);
    const [table,one,two,list,state]=p;
    if(!table||!one||!two||!list||!state||table.opcode!==Opcode.NEWTABLE||
       one.opcode!==Opcode.LOADK||two.opcode!==Opcode.LOADK||list.opcode!==Opcode.SETLIST||
       list.a!==table.a||list.b!==one.a||two.a!==one.a+1||list.c!==3||list.aux!==1||
       state.opcode!==Opcode.LOADNIL||state.a!==table.a+1||table.a<=base+2||
       p.some(i=>pinned(i)||i.defs.some(r=>r<=base+2))||p.slice(1).some(i=>targets.has(i.pc)))return;
    return p;
  };
  for(const [n,prep] of ops.entries()){
    const guard=ops[n+1];
    if(prep.opcode!==Opcode.FORNPREP||prep.jumpTarget===undefined||!guard||!truthJump(guard.opcode)||
       guard.jumpTarget===undefined||targets.has(guard.pc)||pinned(guard))continue;
    const idx=where.get(guard.jumpTarget);
    if(idx!==n+8)continue;
    const a=tableOps(n+2,prep.a),b=tableOps(idx,prep.a), transfer=ops[idx-1], join=ops[idx+5], iterator=ops[idx+6];
    if(!a||!b||!transfer||!join||!iterator||transfer.opcode!==Opcode.JUMP||transfer.jumpTarget!==join.pc||
       pinned(transfer)||join.opcode!==Opcode.LOADNIL||join.a!==b[0]!.a+2||
       iterator.opcode!==Opcode.FORGPREP||iterator.a!==b[0]!.a||
       !a.every((i,j)=>i.rawWord===b[j]!.rawWord&&i.aux===b[j]!.aux))continue;
    const step=ops.find(i=>i.pc>iterator.pc&&i.opcode===Opcode.FORNLOOP&&i.a===prep.a&&
      i.jumpTarget===guard.jumpTarget&&i.pc+i.width===prep.jumpTarget);
    if(!step||pinned(step))continue;
    const offset=guard.jumpTarget-guard.pc-1;
    if(offset<0||offset>32767)continue;
    const code=proto.code.slice();
    code[guard.pc]=encodeAd(Opcode.JUMP,0,offset);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [i,op] of instructions.entries())op.originalPc=ops[i]!.originalPc??op.pc;
    return {...proto,code,instructions};
  }
  return proto;
}

/** Join the two preparations for the same singleton iterator. The only
 * permitted difference is a demonstrably unused scratch copy on entry. */
export function shareCopiedSingletonTripEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || !ops.some((i,n) =>
      i.opcode === Opcode.FORNPREP && ops[n+1] && truthJump(ops[n+1]!.opcode))) return proto;
  const suffixAllowed = new Set([Opcode.NOP, Opcode.NEWTABLE, Opcode.DUPTABLE, Opcode.LOADN, Opcode.LOADK,
    Opcode.LOADNIL, Opcode.MOVE, Opcode.SETLIST, Opcode.GETIMPORT, Opcode.GETGLOBAL, Opcode.CALL, Opcode.RETURN]);
  for (const [n,prep] of ops.entries()) {
    const choose = ops[n+1];
    if (prep.opcode !== Opcode.FORNPREP || !choose || !truthJump(choose.opcode)) continue;
    const [left,scratch,value,fill,state,transfer,right,rightValue,rightFill,rightState,nextState,gprep,gstep,nstep] =
      ops.slice(n+2,n+16);
    if (!left || !scratch || !value || !fill || !state || !transfer || !right || !rightValue ||
        !rightFill || !rightState || !nextState || !gprep || !gstep || !nstep) continue;
    if (left.opcode !== Opcode.NEWTABLE || left.a <= prep.a+2 || scratch.opcode !== Opcode.MOVE ||
        value.opcode !== Opcode.LOADK || value.a < left.a+3 ||
        fill.opcode !== Opcode.SETLIST || fill.a !== left.a || fill.b !== value.a || fill.c !== 2 || fill.aux !== 1 ||
        state.opcode !== Opcode.LOADNIL || state.a !== left.a+1 ||
        transfer.opcode !== Opcode.JUMP || transfer.jumpTarget !== nextState.pc ||
        choose.jumpTarget !== right.pc || nextState.opcode !== Opcode.LOADNIL || nextState.a !== left.a+2 ||
        gprep.opcode !== Opcode.FORGPREP || gprep.a !== left.a || gprep.jumpTarget !== gstep.pc ||
        gstep.opcode !== Opcode.FORGLOOP || gstep.a !== left.a || gstep.jumpTarget !== gstep.pc ||
        nstep.opcode !== Opcode.FORNLOOP || nstep.a !== prep.a || nstep.jumpTarget !== right.pc ||
        prep.jumpTarget !== nstep.pc+nstep.width ||
        ![left,value,fill,state].every((i,j) => i.rawWord === [right,rightValue,rightFill,rightState][j]!.rawWord &&
          i.aux === [right,rightValue,rightFill,rightState][j]!.aux)) continue;
    const reg = scratch.a;
    if (reg <= value.a || ops.some(i =>
      (i.capture?.type === CaptureType.REF && i.capture.source === reg) ||
      (isFastCall(i.opcode) && i.pc <= nstep.pc && (i.jumpTarget ?? -1) >= choose.pc) ||
      (i.jumpTarget !== undefined && i.jumpTarget >= choose.pc && i.jumpTarget <= nstep.pc &&
        i !== choose && i !== transfer && i !== gprep && i !== gstep && i !== nstep))) continue;
    const bounded = ops.slice(n+2,n+16);
    const suffix = ops.slice(n+16);
    if (!suffix.length || suffix.at(-1)?.opcode !== Opcode.RETURN ||
        bounded.some(i => i.uses.includes(reg) || (i !== scratch && i.defs.includes(reg))) ||
        suffix.some(i => !suffixAllowed.has(i.opcode) || i.jumpTarget !== undefined ||
          i.uses.includes(reg) || i.call?.argumentCount === "multret" ||
          (i.opcode === Opcode.SETLIST && i.c === 0) || (i.opcode === Opcode.RETURN && i.b === 0))) continue;
    const code = proto.code.slice();
    code[choose.pc] = encodeAd(Opcode.JUMP, 0, right.pc-choose.pc-1);
    const instructions = decodeCodeStream(code, proto.constants.length);
    for (const [i,op] of instructions.entries()) op.originalPc = ops[i]!.originalPc ?? op.pc;
    return {...proto,code,instructions};
  }
  return proto;
}
