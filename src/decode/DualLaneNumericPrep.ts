import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeDominators} from "../cfg/Dominators.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAbc,encodeAd,encodeE,isFastCall,Opcode} from "./Opcode.js";
import {lineAt,type Prototype} from "./Prototype.js";

/** Recover a numeric loop whose prep and step enter separate guarded
 * frontiers of the same closed body. Preserve both frontiers; don't assume
 * their saved conditions or scratch slots agree. */
export function linkDualLaneNumericPrep(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>1024||p.maxStackSize>=254)return p;
  const cfg=buildControlFlowGraph(p);
  const dom=computeDominators(cfg);
  const preps=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNPREP);
  const latches=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  if(preps.length!==1||latches.length!==1)return p;
  const [prepBlock]=preps, [latchBlock]=latches;
  const prep=prepBlock!.instructions.at(-1)!, latch=latchBlock!.instructions.at(-1)!;
  if(prep.pc>=latch.pc||ops.some(i=>i.pc<prep.pc&&
    (i.call?.resultCount==="multret"||i.opcode===Opcode.GETVARARGS&&i.b===0)))return p;
  const cold=prepBlock!.fallthrough, hot=latchBlock!.branch, follow=prepBlock!.branch;
  if(cold===undefined||hot===undefined||follow===undefined||
    cold===hot||follow===hot||follow===cold||latchBlock!.fallthrough===undefined||
    prep.a!==latch.a||dom.dominates(hot,latchBlock!.id)||
    !dom.dominates(prepBlock!.id,latchBlock!.id))return p;
  const isControl=(r:number)=>r>=prep.a&&r<=prep.a+2;
  if(ops.some(i=>i.capture&&isControl(i.capture.source)))return p;
  const separateExit=latchBlock!.fallthrough!==follow;
  const ordinaryExit=latchBlock!.fallthrough;
  const regions=new Set<number>(), active=new Set<number>();
  function walk(id:number):boolean{
    if(id===follow||id===ordinaryExit||id===prepBlock!.id||active.has(id)||regions.size>=64)return false;
    if(regions.has(id))return true;
    const b=cfg.blocks[id];
    if(!b||b.unreachable||!b.successors.length)return false;
    active.add(id);
    for(const i of b.instructions){
      if(i===latch)continue;
      if(i.defs.some(isControl)||i.call&&(i.call.argumentCount==="multret"||i.call.resultCount==="multret"||i.a<=prep.a+2)||
        i.opcode===Opcode.SETLIST&&i.c===0||
        i.opcode===Opcode.GETVARARGS&&i.b===0||i.opcode===Opcode.CLOSEUPVALS||
        i.opcode===Opcode.NATIVECALL||i.capture||i.opcode===Opcode.RETURN)return false;
    }
    if(id!==latchBlock!.id&&!b.successors.every(walk))return false;
    active.delete(id);regions.add(id);return true;
  }
  if(!walk(cold)||!walk(hot)||!regions.has(latchBlock!.id))return p;
  for(const id of regions){
    const b=cfg.blocks[id]!;
    for(const pred of b.predecessors)
      if(!regions.has(pred)&&!cfg.blocks[pred]!.unreachable&&!(id===cold&&pred===prepBlock!.id))return p;
    for(const i of b.instructions)
      if(isFastCall(i.opcode)&&i.jumpTarget!==undefined&&!regions.has(cfg.blockOfPc.get(i.jumpTarget)??-1))return p;
  }
  // Keep native skip bundles intact. Inserts occur at the prep and its
  // physical continuation, never inside a short skip or a native packet.
  if(ops.some(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)&&
    (i.pc<prep.pc&&i.jumpTarget>=prep.pc || separateExit&&i.pc<=latch.pc&&i.jumpTarget>latch.pc)))return p;
  const flag=p.maxStackSize, pcMap=new Map<number,number>(), words:number[]=[], lines:number[]=[], origins:Array<number|undefined>=[];
  const push=(raw:number,line:number,origin?:number,aux?:number)=>{
    words.push(raw);lines.push(line);origins.push(origin);
    if(aux!==undefined){words.push(aux);lines.push(line);}
  };
  // Set the flag before numeric coercion. The first successful trip
  // clears it before the original cold body. Latch trips enter the hot
  // body and never replay the prep. If exit tails differ, the same flag
  // selects the untouched zero-trip or exhausted path.
  const prepLine=lineAt(p,prep.pc)??p.lineDefined, dispatch=prep.pc+2;
  const relocated=(pc:number)=>pc+(pc>prep.pc?3:0)+(separateExit&&pc>latch.pc?1:0);
  for(const i of ops)pcMap.set(i.pc,relocated(i.pc));
  pcMap.set(p.code.length,relocated(p.code.length));
  const exitDispatch=relocated(latch.pc)+1;
  for(const i of ops){
    const line=lineAt(p,i.pc)??p.lineDefined, origin=i.originalPc??i.pc;
    if(i===prep)push(encodeAbc(Opcode.LOADB,flag,1,0),prepLine);
    let raw=i.rawWord;
    if(i.jumpTarget!==undefined){
      const target=i===latch?dispatch:i===prep&&separateExit?exitDispatch:pcMap.get(i.jumpTarget);
      if(target===undefined)return p;
      const offset=target-words.length-1;
      if(i.opcode===Opcode.LOADB||isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT){
        const delta=i.opcode===Opcode.LOADB?offset:offset-1;
        if(delta<0||delta>255)return p;
        raw=(raw&0xffffff)|(delta<<24);
      }else if(i.opcode===Opcode.JUMPX) raw=encodeE(i.opcode,offset);
      else {if(offset< -32768||offset>32767)return p;raw=encodeAd(i.opcode,i.a,offset);}
    }
    push(raw,line,origin,i.aux);
    if(i===latch&&separateExit){
      const d=pcMap.get(cfg.blocks[follow]!.startPc)!-words.length-1;
      if(d< -32768||d>32767)return p;
      push(encodeAd(Opcode.JUMPIF,flag,d),line);
    }
    if(i===prep){
      const d=pcMap.get(cfg.blocks[hot]!.startPc)!-words.length-1;
      if(d< -32768||d>32767)return p;
      push(encodeAd(Opcode.JUMPIFNOT,flag,d),prepLine);
      push(encodeAbc(Opcode.LOADB,flag,0,0),prepLine);
    }
  }
  const code=Uint32Array.from(words), instructions=decodeCodeStream(code,p.constants.length);
  instructions.forEach((i,index)=>{i.originalPc=origins[index];});
  return {...p,code,instructions,maxStackSize:flag+1,lineInfo:p.lineInfo?{
    lineGapLog2:0,deltas:new Uint8Array(lines.length),
    absolute:Int32Array.from(lines.map((line,index)=>line-(lines[index-1]??0))),
  }:undefined};
}
