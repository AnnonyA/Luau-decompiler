import {buildControlFlowGraph,type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Share the peeled outer count check and a copied inner length packet.
 * The inner copy can have a mutable capture; never lift or repeat its
 * closure or close. The only changes are to the two initial entries. */
export function shareNestedRepeatEntryPackets(p:Prototype):Prototype{
  if(p.locals.length||p.feedback.length||p.instructions.length>2600||
     !p.instructions.some(i=>i.opcode===Opcode.JUMPBACK)||
     !p.instructions.some(i=>i.opcode===Opcode.CLOSEUPVALS))return p;
  const cfg=buildControlFlowGraph(p);
  const raw=(a:DecodedInstruction|undefined,b:DecodedInstruction|undefined)=>
    a!==undefined&&b!==undefined&&a.rawWord===b.rawWord&&a.aux===b.aux;
  const numeric=(i:DecodedInstruction|undefined):number|undefined=>{
    if(i?.opcode===Opcode.LOADN)return i.d;
    if(i?.opcode===Opcode.LOADK&&i.constantIndex!==undefined){
      const k=p.constants[i.constantIndex];
      if(k?.kind==="number")return k.value;
    }
  };
  const windows=p.instructions.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?
    [[i.pc,i.jumpTarget] as const]:[]);
  const protectedPc=(pc:number)=>windows.some(([lo,hi])=>lo<=pc&&pc<=hi);
  const proofPure=(id:number|undefined):number|undefined=>{
    for(let n=0;n<4&&id!==undefined;n++){
      const b:BasicBlock=cfg.blocks[id]!;
      if(b.successors.length!==1||b.instructions.some(i=>i.opcode!==Opcode.NOP&&i.opcode!==Opcode.JUMP))return id;
      id=b.successors[0];
    }
  };
  for(const choose of cfg.blocks){
    if(choose.unreachable||choose.successors.length!==2)continue;
    const [allocate,initialize,select]=choose.instructions.slice(-3);
    const initial=numeric(initialize);
    if(allocate?.opcode!==Opcode.NEWTABLE||initial===undefined||!initialize||
       select?.opcode!==Opcode.JUMPIF&&select?.opcode!==Opcode.JUMPIFNOT||
       allocate.a===initialize.a)continue;
    const table=allocate.a,counter=initialize.a;
    if(p.instructions.some(i=>i.capture&&i.capture.type!==CaptureType.UPVAL&&i.capture.source===table||
       i.capture?.type===CaptureType.REF&&i.capture.source===counter))continue;
    for(const [warmId,headId] of [choose.successors,[...choose.successors].reverse()]){
      const warm=cfg.blocks[warmId!]!,head=cfg.blocks[headId!]!;
      if(warm.predecessors.length!==1||warm.predecessors[0]!==choose.id||warm.instructions.length!==5||
         head.instructions.length!==2||head.fallthrough===undefined||head.branch===undefined||
         protectedPc(warm.startPc))continue;
      const [limit,compare]=head.instructions, bound=numeric(limit);
      const [copyLimit,one,advance,copy,split]=warm.instructions;
      const body=cfg.blocks[head.fallthrough]!;
      if(bound===undefined||!(initial<bound)||!limit||compare?.opcode!==Opcode.JUMPIFNOTLT||
         compare.a!==counter||compare.aux!==limit.a||limit.a===counter||limit.a===table||
         !raw(limit,copyLimit)||numeric(one)===undefined||!one||advance?.opcode!==Opcode.ADD||
         advance.a!==counter||advance.b!==counter||advance.c!==one.a||one.a===counter||
         copy?.opcode!==Opcode.MOVE||copy.a!==limit.a||copy.b!==counter||
         (split?.opcode!==Opcode.JUMPIF&&split?.opcode!==Opcode.JUMPIFNOT)||body.instructions.length!==4||
         !body.instructions.slice(0,-1).every((i,n)=>raw(i,warm.instructions[n+1]))||
         body.instructions[3]!.opcode!==split.opcode||body.instructions[3]!.a!==split.a)continue;
      const warmTrue=proofPure(warm.branch), warmFalse=proofPure(warm.fallthrough);
      if(warmTrue===undefined||warmFalse===undefined||warmTrue===warmFalse||
         proofPure(body.branch)!==warmTrue||proofPure(body.fallthrough)!==warmFalse)continue;
      for(const [coldId,tagId] of [[warmTrue,warmFalse],[warmFalse,warmTrue]]){
        const cold=cfg.blocks[coldId!]!,tag=cfg.blocks[tagId!]!;
        if(cold.instructions.length!==3||cold.successors.length!==1||tag.instructions.length!==2||
           tag.successors.length!==1||protectedPc(cold.startPc)||
           cold.predecessors.some(id=>id!==warm.id&&id!==body.id&&
             ![warm.branch,warm.fallthrough,body.branch,body.fallthrough].some(from=>from===id&&proofPure(from)===cold.id)))continue;
        const length=cfg.blocks[tag.successors[0]!]!;
        if(length.instructions.length!==2||length.instructions[1]!.opcode!==Opcode.JUMP||
           length.successors.length!==1||length.successors[0]!==cold.successors[0]||
           !raw(cold.instructions[0],tag.instructions[0])||!raw(cold.instructions[1],tag.instructions[1])||
           !raw(cold.instructions[2],length.instructions[0]))continue;
        const [factor,multiply,len]=cold.instructions;
        if(numeric(factor)===undefined||multiply?.opcode!==Opcode.MUL||
           multiply.b!==copy.a||multiply.c!==factor!.a||len?.opcode!==Opcode.LENGTH||
           len.b!==table||len.a===copy.a||len.a===table||
           multiply.a===copy.a||multiply.a===counter||multiply.a===table||
           factor!.a===table||factor!.a===counter||factor!.a===copy.a)continue;
        const work=cfg.blocks[length.successors[0]!]!;
        const close=work.successors.map(id=>cfg.blocks[id]!).find(b=>
          b.instructions[0]?.opcode===Opcode.CLOSEUPVALS&&b.instructions[0].a===copy.a&&
          b.instructions[1]?.opcode===Opcode.JUMPBACK&&b.successors.length===1&&b.successors[0]===head.id);
        const again=work.successors.map(id=>cfg.blocks[id]!).find(b=>
          b.instructions.length===3&&raw(b.instructions[0],factor)&&raw(b.instructions[1],multiply)&&
          b.instructions[2]!.opcode===Opcode.JUMP&&b.successors.length===1&&b.successors[0]===length.id);
        if(!close||!again||work.successors.length!==2)continue;
        // The copied LENGTH is never a metamethod here: the only uses of
        // the fresh, non-captured owner before the outer exit are list
        // length reads and element writes. The live closure captures its
        // own local cell, not the owner table.
        const pending=[warm.id,head.id],seen=new Set<number>();let safe=true;
        while(pending.length&&seen.size<32&&safe){
          const id=pending.pop()!;
          if(id===head.branch||seen.has(id))continue;
          seen.add(id);const b=cfg.blocks[id]!;
          if(b.unreachable||!b.successors.length){safe=false;break;}
          for(const i of b.instructions){
            if(i.defs.includes(table)||i.defs.includes(counter)&&!raw(i,advance)||
              i.call||isFastCall(i.opcode)||i.opcode===Opcode.NATIVECALL||
              i.opcode===Opcode.GETVARARGS&&i.b===0||
              i.uses.includes(table)&&!((i.opcode===Opcode.LENGTH&&i.b===table)||
                (i.opcode===Opcode.SETTABLE&&i.b===table&&i.a!==table&&i.c!==table))){
              safe=false;break;
            }
          }
          pending.push(...b.successors);
        }
        if(!safe||pending.length)continue;
        const outside=head.startPc-warm.startPc-1,inside=tag.startPc-cold.startPc-1;
        if(outside<-32768||outside>32767||inside<-32768||inside>32767)continue;
        const code=p.code.slice();
        code[warm.startPc]=encodeAd(Opcode.JUMP,0,outside);
        code[cold.startPc]=encodeAd(Opcode.JUMP,0,inside);
        const old=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
        const instructions=decodeCodeStream(code,p.constants.length);
        for(const i of instructions)i.originalPc=old.get(i.pc);
        return {...p,code,instructions};
      }
    }
  }
  return p;
}
