import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAbc,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** A fresh list may be allocated on separate paths just before equivalent
 * selectors. Share that exact packet, leaving path-specific setup in place. */
export function shareGuardedListAllocations(proto:Prototype):Prototype {
  if(proto.locals.length||proto.feedback.length||proto.instructions.length>4096)return proto;
  // A wide list may be emitted as several fixed SETLIST packets
  // before the last open pack. This inventory only selects candidates;
  // the two allocation and selector packets must still match exactly.
  const fixedByTable=new Map<number,Map<number,number[]>>(), open=[];
  for(const i of proto.instructions){
    if(i.opcode!==Opcode.SETLIST)continue;
    const start=i.aux??1;
    if(i.c>1&&start>=1&&start+i.c-1<=256){
      let byStart=fixedByTable.get(i.a);
      if(!byStart)fixedByTable.set(i.a,byStart=new Map());
      const ends=byStart.get(start);
      if(ends)ends.push(start+i.c-1);
      else byStart.set(start,[start+i.c-1]);
    }
    if(i.c===0&&start>1)open.push(i);
  }
  const frontiers=new Map<number,Set<number>>();
  const regs=new Set<number>();
  for(const fill of open){
    const fixed=fixedByTable.get(fill.a);
    if(!fixed)continue;
    let reached=frontiers.get(fill.a);
    if(!reached){
      frontiers.set(fill.a,reached=new Set([1]));
      // SETLIST with fixed results always moves the frontier forward.
      for(const start of reached)for(const end of fixed.get(start)??[])reached.add(end);
    }
    if(reached.has(fill.aux!))regs.add(fill.a);
  }
  if(!regs.size)return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>(), targets=new Set<number>();
  for(const i of proto.instructions){
    if(i.jumpTarget===undefined)continue;
    targets.add(i.jumpTarget);
    if(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  const follow=(id:number):number|undefined=>{
    const seen=new Set<number>();
    for(let n=0;n<6;n++){
      const b=cfg.blocks[id]!;
      if(b.unreachable||seen.has(id))return;
      seen.add(id);
      if(b.instructions.length!==1||b.instructions[0]!.opcode!==Opcode.JUMP)return id;
      if(pinned.has(b.startPc)||b.branch===undefined)return;
      id=b.branch;
    }
  };
  const packets=new Map<string,number[]>();
  for(const b of cfg.blocks){
    if(b.unreachable||b.instructions.length!==3||b.branch===undefined||b.fallthrough===undefined)continue;
    const [alloc,move,guard]=b.instructions;
    if(alloc?.opcode!==Opcode.NEWTABLE||alloc.b!==0||!regs.has(alloc.a)||
        move?.opcode!==Opcode.MOVE||move.a===alloc.a||move.b===alloc.a||
        (guard?.opcode!==Opcode.JUMPIF&&guard?.opcode!==Opcode.JUMPIFNOT)||
        guard.a!==move.a||[alloc.pc,alloc.pc+1,move.pc,guard.pc].some(pc=>pinned.has(pc))||
        [alloc.pc+1,move.pc,guard.pc].some(pc=>targets.has(pc)))continue;
    const taken=follow(b.branch), next=follow(b.fallthrough);
    if(taken===undefined||next===undefined||taken===next||taken===b.id||next===b.id)continue;
    const key=[alloc.rawWord,alloc.aux,move.rawWord,guard.opcode,guard.a,taken,next].join(":");
    const peers=packets.get(key);
    if(peers)peers.push(b.id);else packets.set(key,[b.id]);
  }
  for(const ids of packets.values()){
    if(ids.length!==2)continue;
    const [a,b]=ids.map(id=>cfg.blocks[id]!);
    if(!a||!b||a.successors.includes(b.id)||b.successors.includes(a.id))continue;
    const offset=a.startPc-b.startPc-1;
    if(offset < -32768||offset>32767) continue;
    const code=proto.code.slice();
    code[b.startPc]=encodeAd(Opcode.JUMP,0,offset);
    code[b.startPc+1]=encodeAbc(Opcode.NOP,0,0,0);
    const origin=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=origin.get(i.pc);
    return {...proto,code,instructions};
  }
  return proto;
}
