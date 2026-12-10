import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { CaptureType, encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth=(i:DecodedInstruction|undefined)=>i?.opcode===Opcode.JUMPIF||i?.opcode===Opcode.JUMPIFNOT;

/** A first-trip chooser can lead to two layouts of the same index
 * snapshot. A native numeric index is already a number and therefore true.
 * Follow only that exact truth, retaining the actual closure and native
 * poll edges; distinct physical polls can never stand in for one another. */
export function joinIndexSnapshotTrip(proto:Prototype,children:readonly Prototype[]):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>4300||
    !ops.some((i,n)=>i.opcode===Opcode.FORNPREP&&truth(ops[n+1])))return proto;
 const at=new Map(ops.map(i=>[i.pc,i]));
 const skip=(pc:number|undefined)=>pc===undefined?undefined:at.get(pc);
 const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
 const windows=ops.filter(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB));
 const covered=(pc:number)=>windows.some(i=>i.pc<=pc&&pc<=i.jumpTarget!);
 let cfg:ReturnType<typeof buildControlFlowGraph>|undefined;
 for(const [n,prep] of ops.entries()){
  const test=ops[n+1];
  if(prep.opcode!==Opcode.FORNPREP||!test||!truth(test)||test.jumpTarget===undefined||
     prep.jumpTarget===undefined||covered(test.pc)||targets.has(test.pc))continue;
  const a=test.pc+test.width,b=test.jumpTarget, left=skip(a),right=skip(b);
  if(b<=a||b-a>28||!left||!right||!truth(left)&&!truth(right))continue;
  const steps=ops.slice(n+2,n+38).filter(i=>i.opcode===Opcode.FORNLOOP&&i.a===prep.a&&(i.jumpTarget===a||i.jumpTarget===b));
  if(steps.length!==1)continue;
  const step=steps[0]!,target=step.jumpTarget!;
  if(step.pc<=b||prep.jumpTarget<=step.pc||covered(step.pc))continue;
  const route=(head:number,body?:boolean)=>{
   let pc=head;
   const seen=new Set<number>();
   while(!seen.has(pc)&&seen.size<8&&pc>=a&&pc<=step.pc&&!covered(pc)){
    seen.add(pc);
    const i=at.get(pc);if(!i)return;
    if(body&&i===step)return {stop:i,seen};
    if(!body&&i.opcode===Opcode.NEWCLOSURE)return {stop:i,seen};
    if(truth(i)){
     if(i.a!==prep.a+2||i.jumpTarget===undefined)return;
     pc=i.opcode===Opcode.JUMPIF?i.jumpTarget:pc+i.width;
    }else if(i.opcode===Opcode.NOP)pc+=i.width;
    else if(i.opcode===Opcode.JUMP||body&&i.opcode===Opcode.JUMPX){
     if(i.jumpTarget===undefined)return;
     pc=i.jumpTarget;
    }else return;
   }
  };
  const x=route(a),y=route(b);
  if(!x||!y||x.stop.rawWord!==y.stop.rawWord||x.stop.a>=prep.a&&x.stop.a<=prep.a+2||
     children[proto.childProtoIds[x.stop.d]??-1]?.numUpvalues!==1)continue;
  const c=at.get(x.stop.pc+x.stop.width),d=at.get(y.stop.pc+y.stop.width);
  if(c?.opcode!==Opcode.CAPTURE||d?.opcode!==Opcode.CAPTURE||c.rawWord!==d.rawWord||
     c.capture?.type!==CaptureType.VAL||c.capture.source!==prep.a+2||covered(c.pc)||covered(d.pc))continue;
  const l=route(c.pc+c.width,true),r=route(d.pc+d.width,true);
  if(!l||!r)continue;
  // A JUMPX is a VM poll. Both lanes must execute the very same
  // physical poll in the very same order, not simply jump to one step.
  const polls=(path:Set<number>)=>[...path].filter(pc=>at.get(pc)?.opcode===Opcode.JUMPX).join(",");
  if(polls(l.seen)!==polls(r.seen))continue;
  cfg??=buildControlFlowGraph(proto);
  const b0=cfg.blocks[cfg.blockOfPc.get(test.pc)??-1];
  if(!b0||b0.unreachable||b0.instructions.length!==1||b0.predecessors.length!==1||
     cfg.blocks[b0.predecessors[0]!]!.instructions.at(-1)!==prep)continue;
  const code=proto.code.slice();code[test.pc]=encodeAd(Opcode.JUMP,0,target-test.pc-1);
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const x of instructions)x.originalPc=at.get(x.pc)?.originalPc??x.pc;
  return {...proto,code,instructions};
 }
 return proto;
}
