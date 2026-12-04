import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Preserve the VM top from a fixed-input, open-output call into SETLIST.
 * When two arms have an exactly matching call packet, route both into it
 * rather than representing either result pack as a scalar if-expression.
 * The argument setup remains path specific, and fast and slow call paths
 * (when present) remain one indivisible packet. */
export function joinCopiedOpenListProducers(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>6000||
     !ops.some(i=>i.opcode===Opcode.SETLIST&&i.c===0))return p;
  const cfg=buildControlFlowGraph(p);
  const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  let code:Uint32Array|undefined;
  for(const join of cfg.blocks){
    const sink=join.instructions[0];
    if(join.unreachable||join.predecessors.length!==2||sink?.opcode!==Opcode.SETLIST||
       sink.c!==0||sink.a>=sink.b)continue;
    const read=(id:number)=>{
      const arm=cfg.blocks[id]!;
      if(arm.unreachable||id===join.id||arm.successors.length!==1||arm.successors[0]!==join.id)return;
      const path=arm.instructions;
      let cursor=path.length-1;
      if(path[cursor]?.opcode===Opcode.JUMP)cursor--;
      while(path[cursor]?.opcode===Opcode.NOP)cursor--;
      const call=path[cursor];
      if(call?.opcode!==Opcode.CALL||call.a!==sink.b||call.b===0||call.c!==0)return;
      const lookup=path[cursor-1], fast=path[cursor-2];
      const ownsFast=fast?.opcode===Opcode.FASTCALL&&lookup?.opcode===Opcode.GETIMPORT&&
        lookup.a===call.a&&fast.jumpTarget===call.pc+call.width;
      const packet=ownsFast?path.slice(cursor-2,cursor+1):[call];
      const first=packet[0]!;
      if(packet.some((i,n)=>(n!==0&&targets.has(i.pc))||
         windows.some(([start,end])=>start!== (ownsFast?first.pc:-1)&&start<=i.pc&&i.pc<=end)))return;
      return {first,packet};
    };
    const a=read(join.predecessors[0]!),b=read(join.predecessors[1]!);
    if(!a||!b||a.packet.length!==b.packet.length||
       !a.packet.every((i,n)=>i.rawWord===b.packet[n]?.rawWord&&i.aux===b.packet[n]?.aux))continue;
    const [home,copy]=a.first.pc<b.first.pc?[a.first,b.first]:[b.first,a.first];
    const delta=home.pc-copy.pc-1;
    if(delta< -32768||code&&(code[home.pc]!==home.rawWord||code[copy.pc]!==copy.rawWord))continue;
    code??=p.code.slice();
    code[copy.pc]=encodeAd(Opcode.JUMP,0,delta);
  }
  if(!code)return p;
  const origins=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length);
  for(const i of instructions)i.originalPc=origins.get(i.pc);
  return {...p,code,instructions};
}
