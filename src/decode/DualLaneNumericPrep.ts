import {buildControlFlowGraph,type BasicBlock,type ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeDominators} from "../cfg/Dominators.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAbc,encodeAd,encodeE,isFastCall,Opcode} from "./Opcode.js";
import {lineAt,type Prototype} from "./Prototype.js";

/** Recover a numeric loop whose prep and step enter separate guarded
 * frontiers of the same closed body. Preserve both frontiers; don't assume
 * their saved conditions or scratch slots agree. */
export function linkDualLaneNumericPrep(p:Prototype, guardedRegion=false, sharedExitPrep?:number):Prototype {
  if(!guardedRegion||sharedExitPrep!==undefined)return linkNextDualLane(p,guardedRegion,sharedExitPrep);
  // Rebuild the proof on the relocated instructions after each successful
  // link. A linked pair no longer matches the incoming selector test.
  for(let round=0;round<4;round++){
    const linked=linkNextDualLane(p,true);
    if(linked===p)break;
    p=linked;
  }
  return p;
}

function linkNextDualLane(p:Prototype, guardedRegion:boolean, sharedExitPrep?:number):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>(guardedRegion?4096:1024)||p.maxStackSize>=254)return p;
  if (guardedRegion && !ops.some(i=>i.opcode===Opcode.FORNPREP)) return p;
  const cfg=buildControlFlowGraph(p);
  const preps=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNPREP);
  const latches=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  if(!guardedRegion&&(preps.length!==1||latches.length!==1))return p;
  const dom=computeDominators(cfg);
  // Layout may place a short copy of the hot entry before the step's
  // edge. Identify it only when both packets run identical operations and
  // jump to the exact same continuation. Neither copy is removed.
  const sameEntry = (a:number,b:number):boolean => {
    if(a===b)return true;
    const left=cfg.blocks[a],right=cfg.blocks[b];
    if(!left||!right||left.unreachable||right.unreachable||
      left.successors.length!==1||right.successors.length!==1||
      left.successors[0]!==right.successors[0]||
      left.instructions.length!==right.instructions.length||
      left.instructions.length<2||left.instructions.length>5)return false;
    const tail=left.instructions.length-1;
    return left.instructions.every((i,n)=>{
      const j=right.instructions[n]!;
      if(n===tail)return i.opcode===Opcode.JUMP&&j.opcode===Opcode.JUMP&&i.jumpTarget===j.jumpTarget;
      return (i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEKS||i.opcode===Opcode.MOVE||
        i.opcode===Opcode.LOADNIL||i.opcode===Opcode.LOADN)&&i.rawWord===j.rawWord&&i.aux===j.aux;
    });
  };
  let pairs:[BasicBlock,BasicBlock][];
  if(!guardedRegion) pairs=[[preps[0]!,latches[0]!]];
  else {
    // A later numeric loop can coexist with a split outer loop. Pair only
    // a unique latch on the same register window when the first-trip
    // selector reaches the hot entry or an equivalent packet. The two
    // selector paths are retained even when both packets match.
    pairs=preps.flatMap(b=>{
      const gate=cfg.blocks[b.fallthrough??-1], test=gate?.instructions[0];
      const exitProved=sharedExitPrep!==undefined&&b.instructions.at(-1)!.pc===sharedExitPrep;
      if(sharedExitPrep!==undefined&&!exitProved)return [];
      if(!gate||gate.predecessors.length!==1||gate.predecessors[0]!==b.id)return [];
      if(!exitProved&&(!test||gate.instructions.length!==1||gate.successors.length!==2||
        (test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT)))return [];
      const candidates=latches.filter(l=>l.instructions.at(-1)!.a===b.instructions.at(-1)!.a&&
        l.branch!==undefined&&(exitProved||gate.successors.some(to=>sameEntry(to,l.branch!)))&&!dom.dominates(l.branch,l.id));
      return candidates.length===1?[[b,candidates[0]!] as [BasicBlock,BasicBlock]]:[];
    });
    if(!pairs.length||pairs.length>4)return p;
  }
  const uniquePreps = new Set(pairs.map(([prep])=>prep.id));
  const uniqueLatches = new Set(pairs.map(([,latch])=>latch.id));
  if(uniquePreps.size!==pairs.length||uniqueLatches.size!==pairs.length)return p;
  for(const [prepBlock,latchBlock] of pairs){
    const linked=linkPair(p,cfg,dom,prepBlock,latchBlock,guardedRegion);
    if(linked!==p)return linked;
  }
  return p;
}

function linkPair(
  p:Prototype, cfg:ControlFlowGraph, dom:ReturnType<typeof computeDominators>,
  prepBlock:BasicBlock,latchBlock:BasicBlock,guardedRegion:boolean,
):Prototype {
  const ops=p.instructions;
  const prep=prepBlock.instructions.at(-1)!, latch=latchBlock.instructions.at(-1)!;
  if(prep.pc>=latch.pc)return p;
  // Model possible dynamic VM tops at every actual input edge. A
  // fixed-result CALL closes its produced top; arbitrary branches merge
  // both possibilities, and an unknown native transition leaves both.
  const closed=1,open=2, topBefore=new Map<number,number>(), inTop=new Map([[cfg.entry,closed]]);
  const todo=[cfg.entry]; let budget=ops.length*4+16;
  for(let n=0;n<todo.length&&--budget>=0;n++){
    const block=cfg.blocks[todo[n]!]!;let top=inTop.get(block.id)!;
    for(const i of block.instructions){
      topBefore.set(i.pc,top);
      if(i.call)top=i.call.resultCount==="multret"?open:closed;
      else if(i.opcode===Opcode.GETVARARGS&&i.b===0)top=open;
      else if(i.opcode===Opcode.SETLIST&&i.c===0)top=closed;
      else if(i.opcode===Opcode.NATIVECALL)top=open|closed;
    }
    for(const to of block.successors){
      const before=inTop.get(to)??0, after=before|top;
      if(after!==before){inTop.set(to,after);todo.push(to);}
    }
  }
  if(budget<0||topBefore.get(prep.pc)!==closed||topBefore.get(latch.pc)!==closed)return p;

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
    if(id===follow||id===ordinaryExit||id===prepBlock.id)return false;
    // In guarded mode, revisiting a verified in-progress block simply
    // retains that cycle. Edges, polls and inner iterator packets stay in
    // place; each block still gets the same register/top/entry checks.
    if(active.has(id))return guardedRegion;
    if(regions.has(id))return true;
    if(regions.size+active.size>=(guardedRegion?512:64))return false;
    const b=cfg.blocks[id];
    if(!b||b.unreachable)return false;
    const last=b.instructions.at(-1);
    const returns=last?.opcode===Opcode.RETURN&&last.b>0&&!b.successors.length;
    if(!b.successors.length&&!returns)return false;
    if(returns&&topBefore.get(last!.pc)!==closed)return false;
    active.add(id);
    for(const i of b.instructions){
      if(i===latch)continue;
      if(i.defs.some(isControl)||i.call&&i.a<=prep.a+2||i.opcode===Opcode.CLOSEUPVALS||
        i.opcode===Opcode.NATIVECALL||i.capture||i.opcode===Opcode.RETURN&&(!returns||i!==last))return false;
      const consumes=i.call?.argumentCount==="multret"||i.opcode===Opcode.SETLIST&&i.c===0;
      if(consumes&&topBefore.get(i.pc)!==open)return false;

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
    (i.pc<prep.pc&&i.jumpTarget>=prep.pc || (separateExit&&i.pc<=latch.pc&&i.jumpTarget>latch.pc || i.pc<latch.pc&&i.jumpTarget>=latch.pc))))return p;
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
  const relocated=(pc:number)=>pc+(pc>prep.pc?3:0)+((Number(separateExit)+1)*(pc>latch.pc?1:0));
  for(const i of ops)pcMap.set(i.pc,relocated(i.pc));
  pcMap.set(p.code.length,relocated(p.code.length));
  const exitDispatch=relocated(latch.pc)+2;
  for(const i of ops){
    const line=lineAt(p,i.pc)??p.lineDefined, origin=i.originalPc??i.pc;
    if(i===prep)push(encodeAbc(Opcode.LOADB,flag,1,0),prepLine);
    // Even a fixed-arity native call may reuse stack slots above its
    // callee register. No first-trip information remains live on the
    // latch edge, so reestablish the private flag after the proved
    // closed top, before dispatching or exiting a completed trip.
    if(i===latch)push(encodeAbc(Opcode.LOADB,flag,0,0),line);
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
