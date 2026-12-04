import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/**
 * Both arms create a fresh instance of the same prototype with the same
 * ordered capture slots. Tail-merge the allocation packet, not either arm's
 * initialization. A sibling write after the join must hit the cell opened
 * on the chosen arm, rather than one of two branch-local source bindings.
 */
export function joinCopiedReferenceClosures(p:Prototype,prototypes:readonly Prototype[]):Prototype {
  if(p.locals.length||p.feedback.length||p.instructions.length>4096)return p;
  const creations=new Set<number>();
  if(!p.instructions.some(i=>{
    if(i.opcode!==Opcode.NEWCLOSURE)return false;
    if(creations.has(i.rawWord))return true;
    creations.add(i.rawWord);
    return false;
  }))return p;
  const cfg=buildControlFlowGraph(p);
  const protectedRanges=p.instructions.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  const pinned=(pc:number)=>protectedRanges.some(([first,last])=>first<=pc&&pc<=last);
  const targets=new Set(p.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
  const read=(id:number,join:number)=>{
    const block=cfg.blocks[id]!;
    if(block.unreachable||block.successors.length!==1||block.successors[0]!==join||id===join)return;
    const ops=block.instructions, last=ops.at(-1);
    if(!last||last.opcode===Opcode.JUMPBACK||last.opcode===Opcode.JUMPX)return;
    const end=ops.length-Number(last.opcode===Opcode.JUMP);
    let at=end-1;
    while(at>=0&&end-at<=8&&ops[at]?.opcode===Opcode.CAPTURE)at--;
    const make=ops[at];
    if(!make||make.opcode!==Opcode.NEWCLOSURE||end-at>8||pinned(make.pc))return;
    const packet=ops.slice(at,end);
    if(prototypes[p.childProtoIds[make.d]??-1]?.numUpvalues!==packet.length-1||
       !packet.slice(1).every(i=>i.opcode===Opcode.CAPTURE&&i.capture&&!targets.has(i.pc)&&!pinned(i.pc))||
       !packet.some(i=>i.capture?.type===CaptureType.REF&&i.capture.source!==make.a))return;
    return {make,packet};
  };
  let code:Uint32Array|undefined;
  for(const join of cfg.blocks){
    if(join.unreachable||join.predecessors.length!==2)continue;
    const a=read(join.predecessors[0]!,join.id),b=read(join.predecessors[1]!,join.id);
    if(!a||!b||a.packet.length!==b.packet.length||
       !a.packet.every((i,n)=>i.rawWord===b.packet[n]?.rawWord&&i.aux===b.packet[n]?.aux))continue;
    // Redirect the clone into the byte-identical packet, leaving its own
    // path-specific writes, conditions and polls before that PC intact.
    const [home,clone]=a.make.pc<b.make.pc?[a.make,b.make]:[b.make,a.make];
    const delta=home.pc-clone.pc-1;
    if(delta< -32768||code&&(code[home.pc]!==home.rawWord||code[clone.pc]!==clone.rawWord))continue;
    code??=p.code.slice();
    code[clone.pc]=encodeAd(Opcode.JUMP,0,delta);
  }
  if(!code)return p;
  const originals=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length);
  for(const i of instructions)i.originalPc=originals.get(i.pc);
  return {...p,code,instructions};
}
