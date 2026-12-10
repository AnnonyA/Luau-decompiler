import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const truth=(op:Opcode)=>op===Opcode.JUMPIF||op===Opcode.JUMPIFNOT;
const compare=(op:Opcode)=>op===Opcode.JUMPIFNOTEQ||op===Opcode.JUMPXEQKN;
const primitive=new Set([Opcode.LOADN,Opcode.LOADK,Opcode.LOADKX,Opcode.MOVE]);
const beforeTest=new Set([...primitive,Opcode.MOD,Opcode.MODK]);
const same=(a:DecodedInstruction,b:DecodedInstruction)=>a.rawWord===b.rawWord&&a.aux===b.aux;

/** A numeric iteration can begin with either of two copied modulo dispatch
 * packets. Keep both original continuation routes, including their calls,
 * and select the recurrent packet only when the first copy is equivalent. */
export function shareCopiedNumericModuloEntry(proto:Prototype):Prototype {
 const ops=proto.instructions;
 if(proto.locals.length||proto.feedback.length||ops.length>3000||
   !ops.some((i,n)=>i.opcode===Opcode.FORNPREP&&ops[n+1]&&truth(ops[n+1]!.opcode)))return proto;
 const byPc=new Map(ops.map((o,n)=>[o.pc,n]));
 const at=(pc:number|undefined)=>pc===undefined?undefined:ops[byPc.get(pc)??-1];
 const next=(o:DecodedInstruction)=>at(o.pc+o.width);
 const pins=ops.flatMap(i=>i.jumpTarget!==undefined&&(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||
   i.opcode===Opcode.FINCONSTRUCT)?[[i.pc,i.jumpTarget] as const]:[]);
 const pinned=(o:DecodedInstruction)=>pins.some(([x,y])=>x<=o.pc&&o.pc<=y);
 const targets=new Map<number,number[]>();
 for(const o of ops)if(o.jumpTarget!==undefined){
   const p=targets.get(o.jumpTarget);
   if(p)p.push(o.pc); else targets.set(o.jumpTarget,[o.pc]);
 }
 function trim(o:DecodedInstruction|undefined){
   for(let n=0;o&&n<=4;n++){
     if(o.opcode!==Opcode.JUMP)return o;
     if(pinned(o))return;
     o=at(o.jumpTarget);
   }
 }
 function eqTail(a:DecodedInstruction|undefined,b:DecodedInstruction|undefined){
   for(let n=0;n<=4;n++){
     a=trim(a);b=trim(b);
     if(!a||!b)return false;
     if(a.pc===b.pc)return true;
     if(pinned(a)||pinned(b)||!primitive.has(a.opcode)||!same(a,b))return false;
     a=next(a);b=next(b);
   }
   return false;
 }
 let code:Uint32Array|undefined;
 for(const [n,p] of ops.entries()){
   const sel=ops[n+1],left=ops[n+2];
   if(p.opcode!==Opcode.FORNPREP||p.jumpTarget===undefined||!sel||!left||!truth(sel.opcode)||
     sel.jumpTarget===undefined||sel.jumpTarget<=left.pc||sel.jumpTarget>=p.jumpTarget||
     targets.has(sel.pc)||pinned(sel)||pinned(p))continue;
   const right=at(sel.jumpTarget); if(!right)continue;
   const edges=targets.get(right.pc);
   if(edges?.length!==2||!edges.includes(sel.pc))continue;
   const step=at(edges.find(x=>x!==sel.pc));
   if(!step||step.opcode!==Opcode.FORNLOOP||step.a!==p.a||step.pc<=left.pc||
     step.pc>=p.jumpTarget||step.pc-left.pc>90||pinned(step))continue;
   let a:DecodedInstruction|undefined=left,b:DecodedInstruction|undefined=right,mod=false;
   for(let k=0;a&&b&&k<=6;k++){
     if(a.pc>=right.pc||pinned(a)||pinned(b)||targets.has(a.pc)||(k>0&&targets.has(b.pc)))break;
     if(compare(a.opcode)&&mod&&a.opcode===b.opcode&&a.a===b.a&&a.aux===b.aux){
       if(eqTail(at(a.jumpTarget),at(b.jumpTarget))&&eqTail(next(a),next(b))) {
         code??=proto.code.slice();code[sel.pc]=encodeAd(Opcode.JUMP,0,right.pc-sel.pc-1);
       }
       break;
     }
     if(!beforeTest.has(a.opcode)||!same(a,b))break;
     if(a.opcode===Opcode.MOD||a.opcode===Opcode.MODK)mod=true;
     a=next(a);b=next(b);
   }
 }
 if(!code)return proto;
 const instructions=decodeCodeStream(code,proto.constants.length);
 for(const [n,o] of instructions.entries())o.originalPc=ops[n]!.originalPc??o.pc;
 return {...proto,code,instructions};
}
