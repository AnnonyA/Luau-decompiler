import {buildControlFlowGraph,type BasicBlock,type ControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {computeDominators,type DominatorTree} from "../cfg/Dominators.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {CaptureType,encodeAbc,encodeAd,encodeE,isFastCall,Opcode} from "./Opcode.js";
import {lineAt,type Prototype} from "./Prototype.js";

/** Recover a numeric loop whose prep and step enter separate guarded
 * frontiers of the same closed body. Preserve both frontiers; don't assume
 * their saved conditions or scratch slots agree. */
export function linkDualLaneNumericPrep(input:Prototype):Prototype {
  let p=input;
  for(let i=0;i<4;i++){
    const next=select(p);
    if(next===p)break;
    p=next;
  }
  return p;
}

function select(p:Prototype):Prototype {
  if(p.locals.length>4||p.feedback.length||p.instructions.length>2600||p.maxStackSize>=254)return p;
  const cfg=buildControlFlowGraph(p), dom=computeDominators(cfg);
  const preps=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNPREP);
  const steps=cfg.blocks.filter(b=>!b.unreachable&&b.instructions.at(-1)?.opcode===Opcode.FORNLOOP);
  let attempts=0;
  for(const prepBlock of preps)for(const latchBlock of steps){
    const prep=prepBlock.instructions.at(-1)!, latch=latchBlock.instructions.at(-1)!;
    if(prep.a!==latch.a||prep.pc>=latch.pc||latchBlock.branch===undefined||
       dom.dominates(latchBlock.branch,latchBlock.id)||!dom.dominates(prepBlock.id,latchBlock.id))continue;
    if(++attempts>24)return p;
    const q=rewrite(p,cfg,dom,prepBlock,latchBlock);
    if(q!==p)return q;
  }
  return p;
}

function rewrite(p:Prototype,cfg:ControlFlowGraph,dom:DominatorTree,prepBlock:BasicBlock,latchBlock:BasicBlock):Prototype{
  const ops=p.instructions,prep=prepBlock.instructions.at(-1)!,latch=latchBlock.instructions.at(-1)!;
  // Retain only verified whole-loop debug bindings. A source name with
  // a lifetime starting or ending between the two native entries cannot
  // be carried across the new common header.
  const localRegisters=new Set<number>();
  const nativeBoundaries=new Set([...ops.map(i=>i.pc),p.code.length]);
  for(const local of p.locals){
    if(local.register>=p.maxStackSize||local.startPc>prep.pc||
       local.endPc<=latch.pc||!nativeBoundaries.has(local.startPc)||
       !nativeBoundaries.has(local.endPc)||localRegisters.has(local.register)||
       local.register>=prep.a&&local.register<=prep.a+2)return p;
    localRegisters.add(local.register);
  }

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
  // Register numbers are reused by later lexical lifetimes. Reject
  // exposed control cells only when a referring closure can still be
  // open on some entry to this prep; later captures do not count.
  if(ops.some(i=>i.capture?.type===CaptureType.REF&&isControl(i.capture.source))){
    const masks=new Map<number,number>([[cfg.entry,0]]);
    const pending=[cfg.entry];
    let atPrep=0,remaining=ops.length*5+16;
    for(let at=0;at<pending.length&&--remaining>=0;at++){
      const block=cfg.blocks[pending[at]!]!;
      let opened=masks.get(block.id)!;
      for(const op of block.instructions){
        if(op===prep)atPrep|=opened;
        if(op.capture?.type===CaptureType.REF&&isControl(op.capture.source))opened|=1<<(op.capture.source-prep.a);
        if(op.opcode===Opcode.CLOSEUPVALS){
          for(let r=0;r<3;r++)if(prep.a+r>=op.a)opened&=~(1<<r);
        }
      }
      for(const target of block.successors){
        const past=masks.get(target),next=(past??0)|opened;
        if(past!==next){masks.set(target,next);pending.push(target);}
      }
    }
    if(remaining<0||atPrep)return p;
  }
  const nativeClose=latchBlock.instructions.at(-2);
  const closedCells=nativeClose?.opcode===Opcode.CLOSEUPVALS&&nativeClose.a>prep.a+2 ? nativeClose.a : undefined;
  let hasCapturedCell=false, hasCall=false, hasAlternateReturn=false;
  const separateExit=latchBlock!.fallthrough!==follow;
  const ordinaryExit=latchBlock!.fallthrough;
  // A body edge to the proven common exit is a break, not another trip.
  // Keep even the zero/exhausted adapters in place; only plain JMP or NOP
  // are transparent for identifying the shared block (never JMPBACK/JMPX).
  function deadSimpleExit(id:number):number {
    const visited=new Set<number>();
    while(visited.size<16&&!visited.has(id)){
      visited.add(id);
      const b=cfg.blocks[id]!;
      if(b.successors.length!==1||b.instructions.length===0||
         !b.instructions.every(i=>i.opcode===Opcode.NOP||i.opcode===Opcode.JUMP))break;
      id=b.successors[0]!;
    }
    return id;
  }
  const commonExit=deadSimpleExit(follow), sharesExit=commonExit===deadSimpleExit(ordinaryExit);
  const regions=new Set<number>(), active=new Set<number>();
  let breaksBody=false;
  function walk(id:number):boolean{
    if(sharesExit&&(id===follow||id===ordinaryExit||id===commonExit)){
      breaksBody=true;return topBefore.get(cfg.blocks[id]!.startPc)===closed;
    }
    if(id===follow||id===ordinaryExit||id===prepBlock!.id||active.has(id)||regions.size>=64)return false;
    if(regions.has(id))return true;
    const b=cfg.blocks[id];
    if(!b||b.unreachable)return false;
    const last=b.instructions.at(-1);
    const returns=last?.opcode===Opcode.RETURN&&last.b>0&&!b.successors.length;
    if(!b.successors.length&&!returns)return false;
    if(returns&&topBefore.get(last!.pc)!==closed)return false;
    active.add(id);
    for(const i of b.instructions){
      if(i===latch)continue;
      if(i.defs.some(isControl)||i.call&&i.a<=prep.a+2||
        i.opcode===Opcode.CLOSEUPVALS&&i!==nativeClose||i.opcode===Opcode.NATIVECALL||
        i.opcode===Opcode.RETURN&&(!returns||i!==last)||
        i.opcode===Opcode.FORNPREP||i.opcode===Opcode.FORNLOOP||
        i.opcode===Opcode.FORGPREP||i.opcode===Opcode.FORGPREP_INEXT||
        i.opcode===Opcode.FORGPREP_NEXT||i.opcode===Opcode.FORGLOOP)return false;
      if(i.capture?.type===CaptureType.REF){
        if(isControl(i.capture.source)||closedCells===undefined||i.capture.source<closedCells)return false;
        hasCapturedCell=true;
      }
      hasCall ||= !!i.call||isFastCall(i.opcode);
      hasAlternateReturn ||= i.opcode===Opcode.RETURN;
      const consumes=i.call?.argumentCount==="multret"||i.opcode===Opcode.SETLIST&&i.c===0;
      if(consumes&&topBefore.get(i.pc)!==open)return false;

    }
    if(id!==latchBlock!.id&&!b.successors.every(walk))return false;
    active.delete(id);regions.add(id);return true;
  }
  if(!walk(cold)||!walk(hot)||!regions.has(latchBlock!.id))return p;
  // REF cells remain iteration-private only if the replaying path goes
  // through the identical native close and contains no call or early return.
  // The source loop must not carry any of those cells over its latch.
  if(hasCapturedCell&&(hasCall||hasAlternateReturn||breaksBody))return p;

  if(p.locals.some(local=>[...regions].some(id=>
    cfg.blocks[id]!.instructions.some(i=>i.pc<local.startPc||i.pc>=local.endPc))))return p;

  for(const id of regions){
    const b=cfg.blocks[id]!;
    for(const pred of b.predecessors)
      if(!regions.has(pred)&&!cfg.blocks[pred]!.unreachable&&!(id===cold&&pred===prepBlock!.id))return p;
    for(const i of b.instructions)
      if(isFastCall(i.opcode)&&i.jumpTarget!==undefined&&!regions.has(cfg.blockOfPc.get(i.jumpTarget)??-1))return p;
  }
  // Do not split a native short-skip packet. A fixed-result FASTCALL
  // whose fallback CALL immediately precedes the latch is the one
  // exception: both paths already meet at that boundary. Keep its CALL
  // offset unchanged and let both paths execute the inserted reset.
  const beforeLatch=ops[ops.indexOf(latch)-1];
  const exactFastcallLatch=(i:typeof prep)=>isFastCall(i.opcode)&&
    i.jumpTarget===latch.pc&&beforeLatch?.opcode===Opcode.CALL&&
    beforeLatch.call?.resultCount!==undefined&&beforeLatch.call.resultCount!=="multret"&&
    beforeLatch.pc>i.pc&&topBefore.get(i.pc)===closed;
  if(ops.some(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)&&
    (i.pc<prep.pc&&i.jumpTarget>=prep.pc ||
      separateExit&&i.pc<=latch.pc&&i.jumpTarget>latch.pc ||
      i.pc<latch.pc&&i.jumpTarget>=latch.pc&&!exactFastcallLatch(i))))return p;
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
    // An open pack may have reused stack space while the body ran.
    // Reestablish the private flag only after the native top is closed.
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
  // Map both ends of each half-open interval to the same original
  // instruction boundary; synthetic dispatch instructions have no names.
  const locals=p.locals.map(local=>({...local,
    startPc:relocated(local.startPc),endPc:relocated(local.endPc)}));
  return {...p,code,instructions,locals,maxStackSize:flag+1,lineInfo:p.lineInfo?{
    lineGapLog2:0,deltas:new Uint8Array(lines.length),
    absolute:Int32Array.from(lines.map((line,index)=>line-(lines[index-1]??0))),
  }:undefined};
}
