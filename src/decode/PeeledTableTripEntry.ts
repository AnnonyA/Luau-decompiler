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
