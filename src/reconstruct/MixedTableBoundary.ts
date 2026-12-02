import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Key=string|boolean|number;
const fastCalls=new Set([Opcode.FASTCALL,Opcode.FASTCALL1,Opcode.FASTCALL2,Opcode.FASTCALL2K,Opcode.FASTCALL3]);
const inputs=new Set([Opcode.NOP,Opcode.MOVE,Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADB,Opcode.LOADNIL,
  Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.GETUPVAL,Opcode.GETTABLE,Opcode.GETTABLEKS,Opcode.GETTABLEN,Opcode.NAMECALL,
  Opcode.CALL,Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MOD,Opcode.POW,Opcode.IDIV,
  Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK,Opcode.MODK,Opcode.POWK,Opcode.IDIVK,Opcode.MINUS,Opcode.NOT,Opcode.LENGTH]);
const caches=new WeakMap<Prototype,{positions:Map<number,number>;jumps:Map<number,number[]>}>();
function index(proto:Prototype){
  const old=caches.get(proto);if(old)return old;
  const positions=new Map<number,number>(),jumps=new Map<number,number[]>();
  for(const [i,op] of proto.instructions.entries()){
    positions.set(op.pc,i);
    if(op.jumpTarget===undefined)continue;
    const incoming=jumps.get(op.jumpTarget)??[];
    incoming.push(op.pc);jumps.set(op.jumpTarget,incoming);
  }
  const entry={positions,jumps};caches.set(proto,entry);return entry;
}
const stores=new Set([Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN]);
function constantKey(proto:Prototype,k:number):Key|undefined{
  const value=proto.constants[k];
  if(value?.kind==="string"||value?.kind==="boolean"||value?.kind==="number"&&!Number.isNaN(value.value))return value.value;
}

function recordValue(proto:Prototype,op:DecodedInstruction,values:Map<number,Key>){
  const previous=values.get(op.b);
  if(op.opcode===Opcode.CALL&&op.c===0)
    for(const key of values.keys())if(key>=op.a)values.delete(key);
  for(const reg of op.defs)values.delete(reg);
  if(op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX){
    const key=constantKey(proto,op.constantIndex??-1);
    if(key!==undefined)values.set(op.a,key);
  }else if(op.opcode===Opcode.LOADN)values.set(op.a,op.d);
  else if(op.opcode===Opcode.LOADB)values.set(op.a,op.b!==0);
  else if(op.opcode===Opcode.MINUS&&typeof previous==="number")values.set(op.a,-previous);
  else if(op.opcode===Opcode.MOVE&&previous!==undefined)values.set(op.a,previous);
}

/** A single-line mixed constructor followed by a distinct assignment to an
 * existing key must retain its initial hash allocation and insertion order.
 * Do not absorb the later write as a new literal field. With stripped scope
 * names require the original hash capacity to be full before the later write:
 * including even one more keyed field would have required a larger NEWTABLE. */
export function mixedTableLastStore(proto:Prototype,candidate:DecodedInstruction):DecodedInstruction|undefined{
  if(!proto.lineInfo||candidate.opcode!==Opcode.NEWTABLE||candidate.aux!==0||candidate.b<2||candidate.b>6||
     proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto);
  const at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const alloc=proto.instructions[at]!;
  if(alloc.rawWord!==candidate.rawWord||alloc.aux!==candidate.aux)return;
  const line=lineAt(proto,alloc.pc);
  if(line===undefined||line===0)return;
  const keys=new Set<Key>(),values=new Map<number,Key>();
  let mixed=false,scanning=at+1,last:DecodedInstruction|undefined;
  const ss=proto.instructions;
  for(;scanning<ss.length&&scanning<=at+64;scanning++){
    const op=ss[scanning]!;
    if(lineAt(proto,op.pc)!==line)break;
    const incoming=jumps.get(op.pc);
    if(incoming?.some(p=>p<=alloc.pc||p>=op.pc))return;
    if(incoming)values.clear();
    if(stores.has(op.opcode)){
      if(op.b!==alloc.a||op.a===alloc.a||op.opcode===Opcode.SETTABLE&&op.c===alloc.a)return;
      const key=op.opcode===Opcode.SETTABLEKS?constantKey(proto,op.constantIndex??-1):
        op.opcode===Opcode.SETTABLEN?op.c+1:values.get(op.c);
      if(key===undefined||keys.has(key))return;
      keys.add(key);last=op;
      mixed ||= typeof key!=="string"||!isValidIdentifier(key);
      continue;
    }
    if(op.uses.includes(alloc.a)||op.defs.includes(alloc.a))return;
    if(fastCalls.has(op.opcode)){
      if(op.jumpTarget===undefined||op.jumpTarget<=op.pc||lineAt(proto,op.jumpTarget)!==line) return;
      // The fallback call replaces the same result window on both paths.
      // Forget all tracked temporary-key values after it, not just the base.
      values.clear();
      continue;
    }
    if(!inputs.has(op.opcode)||op.jumpTarget!==undefined||op.opcode===Opcode.LOADB&&op.c!==0||
       op.opcode===Opcode.CALL&&op.a<=alloc.a)return;
    recordValue(proto,op,values);
  }
  const capacity=2**(alloc.b-1);
  const next=ss[scanning];
  if(!last||ss[scanning-1]!==last||!next||!mixed||keys.size<2||
     2**Math.ceil(Math.log2(keys.size))!==capacity||jumps.has(next.pc))return;
  if(proto.locals.length){
    const lives=proto.locals.filter(l=>l.register===alloc.a&&l.startPc<=next.pc&&l.endPc>next.pc);
    if(lives.length!==1||lives[0]!.startPc!==next.pc||!isValidIdentifier(lives[0]!.name))return;
  }else if(keys.size!==capacity)return;
  values.clear();
  for(let j=scanning;j<Math.min(scanning+64,ss.length);j++){
    const op=ss[j]!;
    if(jumps.has(op.pc)||op.jumpTarget!==undefined||op.opcode===Opcode.RETURN||op.defs.includes(alloc.a)||
       op.capture?.source===alloc.a||op.opcode===Opcode.CLOSEUPVALS&&op.a<=alloc.a)return;
    if(!op.uses.includes(alloc.a)){recordValue(proto,op,values);continue;}
    if(!stores.has(op.opcode)||op.b!==alloc.a||op.a===alloc.a||op.opcode===Opcode.SETTABLE&&op.c===alloc.a)return;
    const key=op.opcode===Opcode.SETTABLEKS?constantKey(proto,op.constantIndex??-1):
      op.opcode===Opcode.SETTABLEN?op.c+1:values.get(op.c);
    const here=lineAt(proto,op.pc);
    return key!==undefined&&keys.has(key)&&here!==undefined&&here>line?last:undefined;
  }
}

/** A native named template reserves its own key layout before evaluating
 * any field initializer. Keep it separate from writes that the following
 * code makes to those already-created keys. Only close at the last
 * one-to-one native field Store on the constructor's physical line. */
export function namedTemplateLastStore(proto:Prototype,candidate:DecodedInstruction):DecodedInstruction|undefined{
  if(!proto.lineInfo||candidate.opcode!==Opcode.DUPTABLE||proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto),at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const alloc=proto.instructions[at]!;
  if(alloc.rawWord!==candidate.rawWord||alloc.aux!==candidate.aux)return;
  const template=proto.constants[alloc.d],line=lineAt(proto,alloc.pc);
  if(line===undefined||line===0||template?.kind!=="table"&&template?.kind!=="tableWithConstants")return;
  const entries=template.kind==="table"?template.keys.map(key=>({key,value:-1})):template.entries;
  if(entries.length<2||entries.length>16)return;
  const keys=new Set<string>(),dynamic:string[]=[];
  for(const {key,value} of entries){
    const k=constantKey(proto,key),v=proto.constants[value];
    if(typeof k!=="string"||!isValidIdentifier(k)||keys.has(k))return;
    if(value<0)dynamic.push(k);
    else if(v?.kind!=="nil"&&v?.kind!=="string"&&v?.kind!=="boolean"&&v?.kind!=="number")return;
    keys.add(k);
  }
  if(dynamic.length<2)return;
  let seen=0;
  for(let j=at+1;j<Math.min(at+96,proto.instructions.length);j++){
    const op=proto.instructions[j]!;
    if(lineAt(proto,op.pc)!==line||jumps.get(op.pc)?.some(t=>t<=alloc.pc||t>=op.pc))return;
    if(op.opcode===Opcode.SETTABLEKS&&op.b===alloc.a&&op.a!==alloc.a){
      if(constantKey(proto,op.constantIndex??-1)!==dynamic[seen++])return;
      if(seen!==dynamic.length)continue;
      const next=proto.instructions[j+1],nextLine=next&&lineAt(proto,next.pc);
      if(!next||nextLine===undefined||nextLine<=line||jumps.has(next.pc))return;
      const debug=proto.locals.filter(l=>l.register===alloc.a&&l.startPc<=next.pc&&l.endPc>next.pc);
      if(proto.locals.length&&(debug.length!==1||debug[0]!.startPc!==next.pc||!isValidIdentifier(debug[0]!.name)))return;
      return op;
    }
    // Scratch values can have side effects (a lookup, an argument call or
    // metamethod), but cannot see, replace or pass the unexposed table.
    if(op.uses.includes(alloc.a)||op.defs.some(r=>r<=alloc.a))return;
    if(fastCalls.has(op.opcode)){
      if(op.jumpTarget===undefined||op.jumpTarget<=op.pc||lineAt(proto,op.jumpTarget)!==line)return;
    }else if((!inputs.has(op.opcode)&&op.opcode!==Opcode.CONCAT)||op.jumpTarget!==undefined||
             op.opcode===Opcode.CALL&&op.a<=alloc.a)return;
  }
}

/** Complete an unexposed mixed-field table at its exact debug-owned
 * declaration boundary. Field lines may span multiple source rows; the
 * new local must physically start only after the last native store. */
export function nativeMixedRecordTail(proto:Prototype,candidate:DecodedInstruction,unoptimized:boolean):DecodedInstruction|undefined{
  if(!proto.lineInfo||candidate.opcode!==Opcode.NEWTABLE||candidate.aux!==0||candidate.b<2||candidate.b>6||
     !proto.locals.length&&!unoptimized||proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto),at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const ops=proto.instructions,alloc=ops[at]!;
  if(alloc.rawWord!==candidate.rawWord||alloc.aux!==candidate.aux||
     proto.locals.some(l=>l.register===alloc.a&&l.startPc<=alloc.pc&&l.endPc>alloc.pc))return;
  const candidates=proto.locals.filter(l=>l.register===alloc.a&&l.startPc>alloc.pc&&
    (positions.get(l.startPc)??Infinity)-at<=80&&l.endPc>l.startPc);
  if(proto.locals.length&&(candidates.length!==1||!isValidIdentifier(candidates[0]!.name)))return;
  const declared=candidates.length===1?positions.get(candidates[0]!.startPc):undefined;
  if(declared!==undefined&&(declared-at<4||jumps.has(ops[declared]!.pc))||!lineAt(proto,alloc.pc))return;
  const capacity=2**(alloc.b-1);
  let boundary=declared??Math.min(at+81,ops.length-1);
  let line=lineAt(proto,alloc.pc)!,last:DecodedInstruction|undefined;
  const keys=new Set<Key>(),values=new Map<number,Key>();
  let mixed=false;
  for(let i=at+1;i<boundary;i++){
    const op=ops[i]!,here=lineAt(proto,op.pc);
    if(!here||here<line||jumps.has(op.pc)||op.jumpTarget!==undefined||op.capture||op.defs.some(r=>r<=alloc.a))return;
    line=here;
    if(stores.has(op.opcode)){
      if(op.b!==alloc.a||op.a<=alloc.a||op.opcode===Opcode.SETTABLE&&op.c<=alloc.a)return;
      const key=op.opcode===Opcode.SETTABLEKS?constantKey(proto,op.constantIndex??-1):
        op.opcode===Opcode.SETTABLEN?op.c+1:values.get(op.c);
      if(key===undefined||keys.has(key))return;
      keys.add(key);last=op;mixed||=typeof key!=="string"||!isValidIdentifier(key);
      if(declared===undefined&&keys.size===capacity){boundary=i+1;break;}
      continue;
    }
    if(op.uses.includes(alloc.a)||!inputs.has(op.opcode)&&op.opcode!==Opcode.CONCAT||
       op.call&&(op.call.resultCount!==1||op.call.argumentCount==="multret")||
       op.opcode===Opcode.LOADB&&op.c!==0)return;
    recordValue(proto,op,values);
  }
  if(!last||last!==ops[boundary-1]||!mixed||keys.size<2||
     2**Math.ceil(Math.log2(keys.size))!==capacity||!ops[boundary]||
     (lineAt(proto,ops[boundary]!.pc)??0)<=line)return;
  if(declared!==undefined)return last;
  // No declaration record survives in stripped O0. A full native hash
  // allocation, then a later store to the same existing literal key,
  // marks the original boundary; another constructor field would have
  // required additional initial hash capacity in this mixed layout.
  if(keys.size!==capacity)return;
  values.clear();
  for(let i=boundary;i<Math.min(boundary+48,ops.length);i++){
    const op=ops[i]!;
    if(jumps.has(op.pc)||op.jumpTarget!==undefined||op.opcode===Opcode.RETURN||op.defs.includes(alloc.a)||
       op.capture?.source===alloc.a||op.opcode===Opcode.CLOSEUPVALS&&op.a<=alloc.a||
       op.a<=alloc.a&&(op.call?.argumentCount==="multret"||op.call?.resultCount==="multret"||
         op.opcode===Opcode.GETVARARGS&&op.b===0))return;
    if(!op.uses.includes(alloc.a)){recordValue(proto,op,values);continue;}
    if(!stores.has(op.opcode)||op.b!==alloc.a||op.a===alloc.a||op.opcode===Opcode.SETTABLE&&op.c===alloc.a)return;
    const key=op.opcode===Opcode.SETTABLEKS?constantKey(proto,op.constantIndex??-1):
      op.opcode===Opcode.SETTABLEN?op.c+1:values.get(op.c);
    if(key!==undefined&&keys.has(key)&&(lineAt(proto,op.pc)??0)>line)return last;
    return;
  }
}

/** A positive native debug lifetime begins at the instruction following a
 * full fixed positional initializer. A following store is a statement on
 * the installed local, not an extra constructor key. Do not split any open
 * packet or a table whose lifetime began before its physical allocation. */
export function nativeFixedArrayLastStore(proto:Prototype,candidate:DecodedInstruction):DecodedInstruction|undefined{
  if(!proto.lineInfo||!proto.locals.length||candidate.opcode!==Opcode.NEWTABLE||candidate.b!==0||
     candidate.aux===undefined||candidate.aux<1||candidate.aux>64||proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto),at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const ops=proto.instructions,alloc=ops[at]!;
  if(alloc.rawWord!==candidate.rawWord||alloc.aux!==candidate.aux)return;
  const origins=proto.locals.filter(l=>l.register===alloc.a&&l.endPc>alloc.pc);
  if(origins.some(l=>l.startPc<=alloc.pc))return;
  const owner=origins.find(l=>isValidIdentifier(l.name)&&l.startPc>alloc.pc&&
    (positions.get(l.startPc)??Infinity)-at<=120&&l.endPc>l.startPc);
  if(!owner)return;
  const boundary=positions.get(owner.startPc);
  if(boundary===undefined||jumps.has(owner.startPc)||boundary<=at+1)return;
  const last=ops[boundary-1]!,firstLine=lineAt(proto,alloc.pc),nextLine=lineAt(proto,owner.startPc);
  if(last.opcode!==Opcode.SETLIST||last.a!==alloc.a||last.c<2||
     firstLine===undefined||nextLine===undefined||nextLine<firstLine||last.pc+last.width!==owner.startPc)return;
  let offset=1;
  for(let j=at+1;j<boundary;j++){
    const op=ops[j]!;
    if(jumps.has(op.pc)||op.jumpTarget!==undefined)return;
    if(op.opcode===Opcode.SETLIST){
      if(op.a!==alloc.a||op.aux!==offset||op.c<2||op.c>17)return;
      offset+=op.c-1;continue;
    }
    if(!inputs.has(op.opcode)||op.uses.includes(alloc.a)||op.defs.includes(alloc.a)||
       op.call?.argumentCount==="multret"||op.call?.resultCount==="multret")return;
  }
  if(offset-1!==alloc.aux)return;
  for(let j=boundary;j<Math.min(ops.length,boundary+32)&&ops[j]!.pc<owner.endPc;j++){
    const op=ops[j]!;
    if(jumps.has(op.pc)||op.jumpTarget!==undefined||op.defs.includes(alloc.a)||
       op.capture?.source===alloc.a||op.opcode===Opcode.CLOSEUPVALS&&op.a<=alloc.a||
       op.call?.argumentCount==="multret"||op.call?.resultCount==="multret")return;
    if(!op.uses.includes(alloc.a))continue;
    return stores.has(op.opcode)&&op.b===alloc.a&&op.a!==alloc.a&&
      (op.opcode!==Opcode.SETTABLE||op.c!==alloc.a)&&
      (lineAt(proto,op.pc)??0)>(lineAt(proto,last.pc)??Infinity)?last:undefined;
  }
}

/** One complete named alias field installs a native local before unrelated
 * method writes. This is not a child literal or a deferred exported record. */
export function nativeNamedAliasLastStore(proto:Prototype,candidate:DecodedInstruction):DecodedInstruction|undefined{
  if(!proto.lineInfo||candidate.opcode!==Opcode.DUPTABLE||proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto),at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const ops=proto.instructions,alloc=ops[at]!,store=ops[at+1],next=ops[at+2];
  if(alloc.rawWord!==candidate.rawWord||!store||!next||store.opcode!==Opcode.SETTABLEKS||
     store.b!==alloc.a||store.a>=alloc.a||jumps.has(store.pc)||jumps.has(next.pc))return;
  const template=proto.constants[alloc.d];
  const key=template?.kind==="table"&&template.keys.length===1?template.keys[0]:
    template?.kind==="tableWithConstants"&&template.entries.length===1&&template.entries[0]!.value<0?
      template.entries[0]!.key:undefined;
  const name=key===undefined?undefined:constantKey(proto,key);
  if(typeof name!=="string"||!isValidIdentifier(name)||constantKey(proto,store.constantIndex??-1)!==name||
     lineAt(proto,store.pc)!==lineAt(proto,alloc.pc)||(lineAt(proto,next.pc)??0)<=(lineAt(proto,store.pc)??Infinity))return;
  if(!proto.locals.length){
    const owner=ops[at-1];
    if(!owner||owner.opcode!==Opcode.NEWTABLE||owner.aux!==0||owner.a!==store.a||
       owner.pc+owner.width!==alloc.pc||jumps.has(alloc.pc)||
       (lineAt(proto,owner.pc)??Infinity)>=(lineAt(proto,alloc.pc)??0))return;
    return store;
  }
  const read=proto.locals.filter(l=>l.register===store.a&&l.startPc<=alloc.pc&&l.endPc>store.pc);
  const write=proto.locals.filter(l=>l.register===alloc.a&&l.startPc<=next.pc&&l.endPc>next.pc);
  if(read.length!==1||write.length!==1||write[0]!.startPc!==next.pc||
     !isValidIdentifier(read[0]!.name)||!isValidIdentifier(write[0]!.name))return;
  return store;
}

/** All static slots of this native template are installed at DUPTABLE.
 * Preserve the original local boundary before distant member writes. */
export function nativeStaticRecordBoundary(proto:Prototype,candidate:DecodedInstruction):DecodedInstruction|undefined{
  if(!proto.lineInfo||candidate.opcode!==Opcode.DUPTABLE||candidate.a>95||proto.instructions.length>18_000)return;
  const {positions,jumps}=index(proto),at=positions.get(candidate.originalPc??candidate.pc);
  if(at===undefined)return;
  const ops=proto.instructions,alloc=ops[at]!,next=ops[at+1];
  const template=proto.constants[alloc.d],line=lineAt(proto,alloc.pc),following=next&&lineAt(proto,next.pc);
  if(alloc.rawWord!==candidate.rawWord||!next||!line||!following||following<=line||jumps.has(next.pc)||
     template?.kind!=="tableWithConstants"||!template.entries.length||template.entries.length>32)return;
  const keys=new Set<string>();
  for(const {key,value} of template.entries){
    const k=proto.constants[key],v=proto.constants[value];
    if(k?.kind!=="string"||keys.has(k.value)||!v||
       v.kind!=="nil"&&v.kind!=="boolean"&&v.kind!=="number"&&v.kind!=="string")return;
    keys.add(k.value);
  }
  let end=Infinity;
  if(proto.locals.length){
    const first=proto.locals.filter(l=>l.register===alloc.a&&l.startPc<=next.pc&&l.endPc>next.pc);
    if(first.length!==1||first[0]!.startPc!==next.pc||!isValidIdentifier(first[0]!.name))return;
    end=first[0]!.endPc;
  }
  for(let i=at+1;i<Math.min(ops.length,at+512);i++){
    const op=ops[i]!;
    if(op.pc>=end||jumps.has(op.pc)||op.jumpTarget!==undefined||op.defs.includes(alloc.a)||
       op.opcode===Opcode.CLOSEUPVALS&&op.a<=alloc.a||op.call?.resultCount==="multret"&&op.a<=alloc.a||
       op.call?.argumentCount==="multret"&&op.a<=alloc.a)return;
    if(!op.uses.includes(alloc.a))continue;
    if(op.opcode!==Opcode.SETTABLEKS||op.b!==alloc.a||op.a===alloc.a)return;
    const k=proto.constants[op.constantIndex??-1];
    return k?.kind==="string"&&!keys.has(k.value)&&(lineAt(proto,op.pc)??0)>line?alloc:undefined;
  }
}
