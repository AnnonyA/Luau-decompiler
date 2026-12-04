import {findCyclicComponents} from "../cfg/Cycles.js";
import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {encodeAd,encodeE,isFastCall,Opcode} from "./Opcode.js";
import {lineAt,type LineInfo,type Prototype} from "./Prototype.js";

/** A peeled path may enter the middle of a loop only to stage a linear
 * register packet before its call or lookup test. Give the outside edge
 * its own identical packet, so the original test dominates later trips.
 * Keep ADDK's potentially effectful evaluation on exactly the same path;
 * no branch, poll, or call is copied. */
export function stagePrivateLoopEntryPackets(p:Prototype):Prototype {
  if(p.locals.length||p.feedback.length||p.instructions.length>6000)return p;
  const end=p.code.length, final=p.instructions.at(-1);
  if(!final||![Opcode.RETURN,Opcode.JUMP,Opcode.JUMPBACK,Opcode.JUMPX].includes(final.opcode)||
     p.instructions.some(i=>i.jumpTarget===end))return p;
  const cfg=buildControlFlowGraph(p), cycles=findCyclicComponents(cfg);
  const windows=p.instructions.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const]:[]);
  const restricted=(pc:number)=>windows.some(([a,b])=>a<=pc&&pc<=b);
  type Plan={transfer:DecodedInstruction;moves:DecodedInstruction[];destination:DecodedInstruction;falls:boolean};
  const plansToApply=new Map<number,Plan>();
  for(const members of cycles){
    const group=new Set(members);
    if(group.has(0))continue;
    const entries=members.flatMap(id=>cfg.blocks[id]!.predecessors.filter(x=>
      !group.has(x)&&!cfg.blocks[x]!.unreachable).map(pred=>({id,pred})));
    if(entries.length<2||entries.length>5)continue;
    for(const id of new Set(entries.map(e=>e.id))){
      const home=cfg.blocks[id]!, guard=home.instructions.at(-1), call=home.instructions.at(-2);
      if(home.successors.length!==2||home.successors.filter(x=>group.has(x)).length!==1||
         !call||!(call.opcode===Opcode.CALL&&call.b!==0&&call.c===2||call.opcode===Opcode.GETTABLE)||
         guard?.opcode!==Opcode.JUMPIF&&guard?.opcode!==Opcode.JUMPIFNOT||
         guard.a!==call.a||restricted(call.pc)||restricted(guard.pc))continue;
      const plans=entries.filter(e=>e.id!==id).map(e=>{
        const parent=cfg.blocks[e.pred]!, transfer=parent.instructions.at(-1);
        if(!transfer||restricted(transfer.pc)||plansToApply.has(transfer.pc))return;
        const hasBranch=parent.branch===e.id, falls=parent.fallthrough===e.id;
        if(hasBranch===falls||
           hasBranch&&transfer.opcode!==Opcode.JUMP&&transfer.opcode!==Opcode.JUMPIF&&transfer.opcode!==Opcode.JUMPIFNOT||
           falls&&(transfer.jumpTarget!==undefined||transfer.opcode===Opcode.RETURN))return;
        if(falls&&restricted(transfer.pc+transfer.width))return;
        const moves:DecodedInstruction[]=[];
        const seen=new Set<number>();
        let current=e.id;
        while(current!==id){
          if(!group.has(current)||seen.has(current)||seen.size>=8)return;
          seen.add(current);
          const block=cfg.blocks[current]!;
          if(block.successors.length!==1||block.instructions.length>8)return;
          for(const op of block.instructions){
            if(restricted(op.pc))return;
            if(op.opcode===Opcode.JUMP||op.opcode===Opcode.NOP)continue;
            if((op.opcode!==Opcode.MOVE&&op.opcode!==Opcode.ADDK)||moves.length>=8)return;
            moves.push(op);
          }
          current=block.successors[0]!;
        }
        return moves.length?{transfer,moves,destination:home.instructions[0]!,falls}:undefined;
      });
      if(!plans.length||plans.some(x=>!x)||new Set(plans.map(x=>x!.transfer.pc)).size!==plans.length)continue;
      for(const q of plans)plansToApply.set(q!.transfer.pc,q!);
      break;
    }
  }
  if(!plansToApply.size)return p;
  const rewritten:number[]=[], lines:number[]=[], sources:(number|undefined)[]=[];
  const mapped=new Map<number,number>();
  let mainLength=0;
  for(const op of p.instructions){
    mapped.set(op.pc,mainLength);
    mainLength+=op.width+Number(plansToApply.get(op.pc)?.falls===true);
  }
  let paddedLength=mainLength;
  const pads=new Map<number,number>();
  for(const [pc,plan] of plansToApply){
    pads.set(pc,paddedLength);
    paddedLength+=plan.moves.length+1;
  }
  if(paddedLength-end>64)return p;
  const push=(word:number,op:DecodedInstruction)=>{
    rewritten.push(word);lines.push(lineAt(p,op.pc)??p.lineDefined);
  };
  for(const op of p.instructions){
    let word=op.rawWord;
    const plan=plansToApply.get(op.pc), dest=plan&&!plan.falls?pads.get(op.pc):
      op.jumpTarget===undefined?undefined:mapped.get(op.jumpTarget);
    if((op.jumpTarget!==undefined||plan&&!plan.falls)&&dest===undefined)return p;
    if(dest!==undefined){
      const delta=dest-rewritten.length-1;
      if(isFastCall(op.opcode)||op.opcode===Opcode.FINCONSTRUCT){
        if(delta-1<0||delta-1>255)return p;
        word=(word&0x00ffffff)|((delta-1)<<24);
      }else if(op.opcode===Opcode.LOADB){
        if(delta<0||delta>255)return p;
        word=(word&0x00ffffff)|(delta<<24);
      }else if(op.opcode===Opcode.JUMPX)word=encodeE(op.opcode,delta);
      else{
        if(delta< -32768||delta>32767)return p;
        word=encodeAd(op.opcode,op.a,delta);
      }
    }
    sources.push(op.originalPc??op.pc);push(word,op);
    if(op.width===2)push(op.aux!,op);
    if(plan?.falls){
      const delta=pads.get(op.pc)!-rewritten.length-1;
      if(delta< -32768||delta>32767)return p;
      sources.push(op.originalPc??op.pc);push(encodeAd(Opcode.JUMP,0,delta),op);
    }
  }
  for(const {moves,destination} of plansToApply.values()){
    for(const move of moves){sources.push(move.originalPc??move.pc);push(move.rawWord,move);}
    const delta=mapped.get(destination.pc)!-rewritten.length-1;
    if(delta< -32768||delta>32767)return p;
    sources.push(destination.originalPc??destination.pc);push(encodeAd(Opcode.JUMP,0,delta),destination);
  }
  const words=Uint32Array.from(rewritten);
  const instructions=decodeCodeStream(words,p.constants.length);
  for(let i=0;i<instructions.length;i++)instructions[i]!.originalPc=sources[i];
  const lineInfo:LineInfo|undefined=p.lineInfo?{
    lineGapLog2:0,deltas:new Uint8Array(words.length),
    absolute:Int32Array.from(lines.map((l,n)=>l-(lines[n-1]??0))),
  }:undefined;
  return {...p,code:words,instructions,lineInfo};
}
