import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {findCyclicComponents} from "../cfg/Cycles.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Give a peeled fixed-result call and its repeated copy one truthiness
 * test. The same physical slot and call shape must flow to the same ordered
 * exits; register setup, fastcall windows, polls and effects are not moved. */
export function shareCopiedCallResultGuards(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>6000)return p;
  const candidates=new Set<string>();
  if(!ops.some((i,n)=>{
    const guard=ops[n+1];
    if(i.opcode!==Opcode.CALL||i.b===0||i.c!==2||guard?.a!==i.a||
       guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT)return false;
    const key=`${i.rawWord}:${guard.opcode}`;
    if(candidates.has(key))return true;
    candidates.add(key);
    return false;
  }))return p;
  const cfg=buildControlFlowGraph(p);
  const cyclic=new Set(findCyclicComponents(cfg).flat());
  if(!cyclic.size)return p;
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  const protectedPc=(pc:number)=>windows.some(([a,b])=>a<=pc&&pc<=b);
  const real=(start:number|undefined):number|undefined=>{
    const seen=new Set<number>();
    let id=start;
    while(id!==undefined&&seen.size<8&&!seen.has(id)){
      seen.add(id);
      const b=cfg.blocks[id];
      if(!b||b.unreachable)return undefined;
      if(b.instructions.some(i=>protectedPc(i.pc)))return id;
      if(b.instructions.some(i=>i.opcode===Opcode.JUMPBACK||i.opcode===Opcode.JUMPX))return id;
      if(b.successors.length!==1||!b.instructions.every(i=>i.opcode===Opcode.JUMP||i.opcode===Opcode.NOP))return id;
      id=b.successors[0];
    }
    return undefined;
  };
  // The same CALL operands alone do not prove the same callee setup.
  // Walk to the reaching definition along each route (only the register
  // packet, never a guessed source name), retaining divergent callees.
  const callee=(id:number,call:DecodedInstruction):string|undefined=>{
    const work=[[id,call.pc] as const],seen=new Set<string>();
    let value:string|undefined, budget=256;
    while(work.length){
      const [n,before]=work.pop()!,key=n+":"+before;
      if(seen.has(key))continue;
      seen.add(key);
      const b=cfg.blocks[n]!;
      if(b.unreachable)continue;
      let found=false;
      for(let at=b.instructions.length-1;at>=0;at--){
        const op=b.instructions[at]!;
        if(op.pc>=before)continue;
        if(--budget<0)return undefined;
        if(op.defs.includes(call.a)){
          if(protectedPc(op.pc)||op.opcode!==Opcode.MOVE&&op.opcode!==Opcode.GETIMPORT&&
             op.opcode!==Opcode.GETGLOBAL&&op.opcode!==Opcode.GETTABLEKS)return undefined;
          const v=op.rawWord+":"+op.aux;
          if(value!==undefined&&value!==v)return undefined;
          value=v;found=true;break;
        }
        if((op.call||op.opcode===Opcode.GETVARARGS&&op.b===0)&&op.a<=call.a)return undefined;
      }
      if(found)continue;
      if(n===cfg.entry||!b.predecessors.length)return undefined;
      for(const pred of b.predecessors)work.push([pred,Infinity]);
    }
    return value;
  };
  type Guard={id:number;producer:DecodedInstruction};
  const groups=new Map<string,Guard[]>();
  for(const b of cfg.blocks){
    if(b.unreachable||b.instructions.length<2)continue;
    const guard=b.instructions.at(-1)!, call=b.instructions.at(-2)!;
    if((guard.opcode!==Opcode.JUMPIF&&guard.opcode!==Opcode.JUMPIFNOT)||
       call.opcode!==Opcode.CALL||call.b===0||call.c!==2||call.a!==guard.a||
       protectedPc(call.pc)||protectedPc(guard.pc))continue;
    const taken=real(b.branch), fall=real(b.fallthrough);
    if(taken===undefined||fall===undefined||taken===fall)continue;
    const source=callee(b.id,call);
    if(source===undefined)continue;
    const key=[call.rawWord,source,guard.opcode,guard.a,taken,fall].join(":");
    const old=groups.get(key);if(old)old.push({id:b.id,producer:call});else groups.set(key,[{id:b.id,producer:call}]);
  }
  let code:Uint32Array|undefined;
  const destinations=new Set<number>();
  for(const group of groups.values()){
    if(group.length!==2)continue;
    const [a,b]=group as [Guard,Guard];
    if(cyclic.has(a.id)===cyclic.has(b.id))continue;
    const [home,copy]=cyclic.has(a.id)?[a,b]:[b,a];
    if(destinations.has(home.producer.pc)||destinations.has(copy.producer.pc))continue;
    const offset=home.producer.pc-copy.producer.pc-1;
    if(offset< -32768||offset>32767)continue;
    code??=p.code.slice();
    code[copy.producer.pc]=encodeAd(Opcode.JUMP,0,offset);
    destinations.add(home.producer.pc);destinations.add(copy.producer.pc);
  }
  if(!code)return p;
  const orig=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length);
  for(const i of instructions)i.originalPc=orig.get(i.pc);
  return {...p,code,instructions};
}
