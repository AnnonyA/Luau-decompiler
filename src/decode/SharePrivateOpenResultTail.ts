import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream, type DecodedInstruction} from "./DecodedInstruction.js";
import {CaptureType, encodeAd, isFastCall, Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

export function sharePrivateOpenResultTail(proto:Prototype):Prototype {
  if(proto.locals.length||proto.feedback.length||
      !proto.instructions.some(i=>i.opcode===Opcode.SETLIST&&i.c===0))return proto;
  const cfg=buildControlFlowGraph(proto);
  const targets=new Set<number>(), pinned=new Set<number>(), captured=new Set<number>();
  for(const i of proto.instructions){
    if(i.capture?.type===CaptureType.REF)captured.add(i.capture.source);
    if(i.jumpTarget===undefined)continue;
    targets.add(i.jumpTarget);
    if(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  const openTouches=(i:DecodedInstruction,reg:number)=>
    (i.call?.argumentCount==="multret"&&i.a+1<=reg)||
    (i.call?.resultCount==="multret"&&i.a<=reg)||
    (i.opcode===Opcode.GETVARARGS&&i.b===0&&i.a<=reg)||
    (i.opcode===Opcode.SETLIST&&i.c===0&&i.b<=reg)||
    (i.opcode===Opcode.RETURN&&i.b===0&&i.a<=reg);
  const truthOnlyAlias=(home:number,start:number,alias:number):boolean=>{
    if(captured.has(alias))return false;
    const seen=new Set<string>(), proven=new Set<string>();
    const check=(id:number,after:number):boolean=>{
      const key=id+":"+after;
      if(proven.has(key))return true;
      if(seen.has(key)||seen.size>=48)return false;
      seen.add(key);
      const b=cfg.blocks[id]!;
      for(const i of b.instructions){
        if(i.pc<=after)continue;
        if(openTouches(i,alias))return false;
        if(i.uses.includes(alias)&&!((i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)&&i.a===alias))
          return false;
        if(i.defs.includes(alias)){proven.add(key);return true;}
      }
      if(!b.successors.every(s=>check(s,-1)))return false;
      proven.add(key);return true;
    };
    return check(home,start);
  };
  const privateEmpty=(home:number,stop:number,reg:number):boolean=>{
    if(captured.has(reg))return false;
    const proven=new Set<string>(), active=new Set<string>();
    let fuel=96;
    const check=(id:number,before:number):boolean=>{
      const key=id+":"+before;
      if(proven.has(key))return true;
      if(active.has(key)||--fuel<0)return false;
      active.add(key);
      const b=cfg.blocks[id]!;
      for(let n=b.instructions.length-1;n>=0;n--){
        const i=b.instructions[n]!;
        if(i.pc>=before)continue;
        if(openTouches(i,reg))return false;
        if(i.defs.includes(reg)){
          if(i.opcode!==Opcode.NEWTABLE||i.a!==reg)return false;
          active.delete(key); proven.add(key); return true;
        }
        if(i.uses.includes(reg)){
          if(i.opcode!==Opcode.MOVE||i.b!==reg||!truthOnlyAlias(id,i.pc,i.a))return false;
        }
      }
      if(!b.predecessors.length||!b.predecessors.every(x=>check(x,Infinity)))return false;
      active.delete(key); proven.add(key); return true;
    };
    return check(home,stop);
  };
  for (const join of cfg.blocks) {
    if(join.unreachable||join.predecessors.length!==2)continue;
    const arm=(id:number)=>{
      const b=cfg.blocks[id]!;
      if(b.unreachable||b.successors.length!==1||b.successors[0]!==join.id)return;
      const tail=b.instructions.at(-1), jump=tail?.opcode===Opcode.JUMP;
      const end=b.instructions.length-(jump?1:0);
      const [call,fill]=b.instructions.slice(end-2,end);
      if(call?.opcode!==Opcode.CALL||call.b<2||call.c!==0||
          fill?.opcode!==Opcode.SETLIST||fill.c!==0||fill.b!==call.a||fill.a>=call.a||fill.aux!==1||
          pinned.has(call.pc)||pinned.has(fill.pc+1)||pinned.has(fill.pc)||
          targets.has(fill.pc)||targets.has(fill.pc+1)||(jump&&pinned.has(tail!.pc)))return;
      return {id,call,fill,jump};
    };
    const a=arm(join.predecessors[0]!),b=arm(join.predecessors[1]!);
    if(!a||!b||a.jump===b.jump||a.call.rawWord!==b.call.rawWord||a.fill.rawWord!==b.fill.rawWord||
        a.fill.aux!==b.fill.aux)continue;
    const reg=a.fill.a;
    const first=join.instructions.find(i=>i.uses.includes(reg)||i.defs.includes(reg)||openTouches(i,reg));
    if (!first||!first.uses.includes(reg)||first.opcode===Opcode.RETURN||
        !privateEmpty(a.id,a.call.pc,reg)||!privateEmpty(b.id,b.call.pc,reg))continue;
    const [copy,common]=a.jump?[a,b]:[b,a];
    const offset=common.call.pc-copy.call.pc-1;
    if(offset < -32768||offset>32767)continue;
    const code=proto.code.slice();
    code[copy.call.pc]=encodeAd(Opcode.JUMP,0,offset);
    const origins=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=origins.get(i.pc);
    return {...proto,code,instructions};
  }
  return proto;
}
