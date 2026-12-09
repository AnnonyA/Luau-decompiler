import { buildControlFlowGraph } from "../cfg/ControlFlowGraph.js";
import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth=(i:DecodedInstruction|undefined)=>i?.opcode===Opcode.JUMPIF||i?.opcode===Opcode.JUMPIFNOT;

/** Match a whole protected open-vararg fallback plus the identical
 * arithmetic comparison, not merely a similar call or matching bytes before
 * different effects. Both comparison outcomes must enter the same physical
 * destination; neither fast path, native step nor any VM poll is moved. */
export function shareCopiedOpenCompareTrip(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>4600||
    !ops.some((i,n)=>i.opcode===Opcode.FORNPREP&&truth(ops[n+1])))return proto;
 const loc=new Map(ops.map((i,n)=>[i.pc,n]));
 const at=(pc:number|undefined)=>pc===undefined?undefined:ops[loc.get(pc)??-1];
 const pins=ops.filter(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT));
 const protectedPc=(pc:number,own?:number)=>pins.some(i=>i.pc!==own&&i.pc<=pc&&pc<=i.jumpTarget!);
 const targets=new Set(ops.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]));
 let cfg:ReturnType<typeof buildControlFlowGraph>|undefined;
 const trace=(head:number,base:number)=>{
  const n=loc.get(head);
  if(n===undefined)return;
  const [arg,fast,shim,vararg,call,pow,limit,compare]=ops.slice(n,n+8);
  if(!arg||!fast||!shim||!vararg||!call||!pow||!limit||!compare||
     arg.opcode!==Opcode.LOADK||fast.opcode!==Opcode.FASTCALL1||shim.opcode!==Opcode.GETIMPORT||
     vararg.opcode!==Opcode.GETVARARGS||vararg.b!==0||call.opcode!==Opcode.CALL||call.b!==0||call.c!==2||
     call.a<=base+2||fast.b!==arg.a||arg.a!==call.a+1||shim.a!==call.a||vararg.a!==call.a+2||
     fast.jumpTarget!==pow.pc||pow.opcode!==Opcode.POWK||pow.a<=base+2||pow.b!==call.a||
     proto.constants[pow.c]?.kind!=="number"||limit.opcode!==Opcode.LOADK||limit.a<=base+2||
     compare.opcode!==Opcode.JUMPIFNOTLE||compare.a!==pow.a||compare.aux!==limit.a||
     [arg,fast,shim,vararg,call,pow,limit,compare].some(i=>protectedPc(i.pc,fast.pc))||
     [fast,shim,vararg,call,pow,limit,compare].some(i=>targets.has(i.pc)&&i.pc!==pow.pc))return;
  const plain=(pc:number|undefined)=>{
   const i=at(pc);
   return i?.opcode===Opcode.JUMP&&!protectedPc(i.pc)?i.jumpTarget:pc;
  };
  return {prefix:[arg,fast,shim,vararg,call,pow,limit].flatMap(i=>[i.rawWord,i.aux??-1]),
   fail:plain(compare.jumpTarget),pass:plain(compare.pc+compare.width)};
 };
 for(const [n,prep] of ops.entries()){
  const choose=ops[n+1];
  if(prep.opcode!==Opcode.FORNPREP||!choose||!truth(choose)||choose.jumpTarget===undefined||
     prep.jumpTarget===undefined||targets.has(choose.pc)||protectedPc(choose.pc))continue;
  const a=choose.pc+choose.width,b=choose.jumpTarget;
  if(b<=a||b-a>128||at(a)?.opcode!==Opcode.LOADK||at(b)?.opcode!==Opcode.LOADK)continue;
  const l=trace(a,prep.a), r=trace(b,prep.a);
  if(!l||!r||l.pass===undefined||l.fail===undefined||l.pass===l.fail||
     l.pass!==r.pass||l.fail!==r.fail||JSON.stringify(l.prefix)!==JSON.stringify(r.prefix))continue;
  const latches=ops.slice(n+2,n+180).filter(i=>i.opcode===Opcode.FORNLOOP&&i.a===prep.a&&i.jumpTarget===b);
  if(latches.length!==1||latches[0]!.pc>=prep.jumpTarget||protectedPc(latches[0]!.pc))continue;
  cfg??=buildControlFlowGraph(proto);
  const bb=cfg.blocks[cfg.blockOfPc.get(choose.pc)??-1];
  if(!bb||bb.unreachable||bb.instructions.length!==1||bb.predecessors.length!==1||
     cfg.blocks[bb.predecessors[0]!]!.instructions.at(-1)!==prep)continue;
  const code=proto.code.slice();code[choose.pc]=encodeAd(Opcode.JUMP,0,b-choose.pc-1);
  const instructions=decodeCodeStream(code,proto.constants.length);
  for(const [i,x] of instructions.entries())x.originalPc=ops[i]!.originalPc??x.pc;
  return {...proto,code,instructions};
 }
 return proto;
}
