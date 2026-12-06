import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream, type DecodedInstruction} from "./DecodedInstruction.js";
import {successors} from "./InstructionEdges.js";
import {encodeAd, isFastCall, Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** A peeled dispatch read can use scratch copies under a redundant truth
 * test. Share its real backedge's read only if both observable continuations
 * agree, including any slot whose first-trip value could otherwise escape. */
export function shareGuardedIndexedCycleEntry(proto: Prototype): Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>2048||
     !ops.some(i=>i.opcode===Opcode.JUMPBACK)||
     ops.some(i=>i.capture||i.opcode===Opcode.CLOSEUPVALS))return proto;
  const at=new Map(ops.map((i,n)=>[i.pc,n])),
    get=(pc:number|undefined)=>pc===undefined?undefined:ops[at.get(pc)??-1],
    next=(i:DecodedInstruction)=>ops[at.get(i.pc)!+1]?.pc;
  const cfg=buildControlFlowGraph(proto), pinned=new Set<number>();
  for(const i of ops)if(i.jumpTarget!==undefined&&
      (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)){
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  const pure=(pc:number|undefined)=>{
    for(let n=0;n<8;n++){
      const i=get(pc);if(!i)return undefined;
      if(pinned.has(i.pc))return i.pc;
      if(i.opcode===Opcode.JUMP||i.opcode===Opcode.JUMPX)pc=i.jumpTarget;
      else if(i.opcode===Opcode.NOP)pc=next(i);
      else return i.pc;
    }
    return undefined;
  };
  const truth=(i:DecodedInstruction)=>i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT;
  const branches=(i:DecodedInstruction)=>{
    const fall=pure(next(i)), take=pure(i.jumpTarget);
    return i.opcode===Opcode.JUMPIF?[take,fall]:[fall,take];
  };
  // Model at most two truth facts, and only carry the dynamic stack top
  // straight from its immediately preceding open producer. A late open
  // consumer cannot prove its range from physical instruction order alone.
  const scratchDead=(start:number,slot:number,guardSlot:number)=>{
    type State={pc:number;yes:number;no:number;open?:number};
    const bit=(r:number)=>r===guardSlot?1:r===slot?2:0;
    const pending:State[]=[{pc:start,yes:0,no:0}], seen=new Set<string>();
    for(let n=0;n<pending.length;n++){
      const {pc,yes,no,open}=pending[n]!, key=[pc,yes,no,open].join(":");
      if(seen.has(key))continue;
      if(seen.size>=1200)return false;
      seen.add(key);
      const i=get(pc);if(!i)return false;
      if(i.uses.includes(slot)||i.opcode===Opcode.FASTCALL||i.opcode===Opcode.FASTPCALL||
         i.opcode===Opcode.NATIVECALL||i.opcode===Opcode.FINCONSTRUCT||
         (open===undefined||open>slot)&&(
           i.call?.argumentCount==="multret"&&i.a<=slot||
           i.opcode===Opcode.RETURN&&i.b===0&&i.a<=slot||
           i.opcode===Opcode.SETLIST&&i.c===0&&i.b<=slot))return false;
      const openProducer=i.call?.resultCount==="multret"||i.opcode===Opcode.GETVARARGS&&i.b===0;
      // An open producer may return no values, so it fences the consumer's
      // top without necessarily overwriting an explicitly read old slot.
      if(i.defs.includes(slot)&&i.jumpTarget===undefined&&!openProducer)continue;
      if(i.opcode===Opcode.RETURN)continue;
      if(truth(i)){
        const mask=bit(i.a), positive=i.opcode===Opcode.JUMPIF;
        for(const value of [true,false]){
          if(value?no&mask:yes&mask)continue;
          const pc=value===positive?i.jumpTarget:next(i);if(pc===undefined)return false;
          pending.push({pc,yes:value?yes|mask:yes&~mask,no:value?no&~mask:no|mask});
        }
        continue;
      }
      const defs=i.defs.reduce((mask,r)=>mask|bit(r),0), b=bit(i.b), a=bit(i.a);
      let y=yes&~defs, f=no&~defs;
      if(i.opcode===Opcode.MOVE){if(yes&b)y|=a;if(no&b)f|=a;}
      if(i.opcode===Opcode.LOADNIL)f|=a;
      if(i.opcode===Opcode.LOADB){if(i.b)y|=a;else f|=a;}
      if(i.opcode===Opcode.LOADN||i.opcode===Opcode.NEWTABLE)y|=a;
      if(i.call||isFastCall(i.opcode)||i.opcode===Opcode.GETVARARGS)y=f=0;
      if(isFastCall(i.opcode)&&i.jumpTarget!==undefined)pending.push({pc:i.jumpTarget,yes:y,no:f});
      const following=next(i);
      for(const pc of successors(i,following)){
        pending.push({pc,yes:y,no:f,open:pc===following&&i.jumpTarget===undefined&&openProducer?i.a:undefined});
      }
    }
    return true;
  };
  for(const from of cfg.blocks){
    const outer=from.instructions.at(-1), cold=outer&&get(next(outer)),
      hot=outer&&get(outer.jumpTarget);
    if(!outer||!truth(outer)||!cold||!hot||cold.opcode!==Opcode.MOVE||
       hot.opcode!==Opcode.GETTABLE||pinned.has(outer.pc)||pinned.has(hot.pc))continue;
    const hotBlock=cfg.blocks[cfg.blockOfPc.get(hot.pc)??-1];
    if(!hotBlock||hotBlock.startPc!==hot.pc||
       !hotBlock.predecessors.some(parent=>cfg.blocks[parent]!.instructions.at(-1)?.opcode===Opcode.JUMPBACK))continue;
    const test1=get(next(cold)), temp=test1&&get(next(test1)), test2=temp&&get(next(temp)),
      use=test2&&get(next(test2)), fallback=test2&&get(test2.jumpTarget);
    if(test1?.opcode!==Opcode.JUMPIFNOT||test2?.opcode!==Opcode.JUMPIFNOT||
       test1.jumpTarget!==test2.pc||test1.a!==cold.a||test2.a!==cold.a||
       temp?.opcode!==Opcode.GETTABLE||temp.b!==hot.b||temp.c!==hot.c||
       use?.opcode!==Opcode.MOVE||use.a!==hot.a||use.b!==temp.a||
       !fallback||fallback.rawWord!==hot.rawWord||
       new Set([cold.a,temp.a,hot.a,hot.b,hot.c]).size!==5||
       cold.a===cold.b||temp.a===cold.b||
       [cold,test1,temp,test2,use,fallback].some(i=>pinned.has(i.pc)))continue;
    let a=get(pure(next(use))), b=get(next(hot));
    if(a?.pc!==pure(next(fallback)))continue;
    let fields=0;
    while(a&&b&&a.opcode===Opcode.GETTABLEKS&&a.rawWord===b.rawWord&&a.aux===b.aux&&
      a.b===hot.a&&a.a!==temp.a&&a.a!==cold.a&&fields<4&&
      ![a.pc,a.pc+1,b.pc,b.pc+1].some(pc=>pinned.has(pc))){
      fields++;a=get(next(a));b=get(next(b));
    }
    if(!fields||!a||!b||!truth(a)||!truth(b)||a.a!==b.a||
       a.a===temp.a||a.a===cold.a)continue;
    const [t,f]=branches(a),[ht,hf]=branches(b);
    if(t===undefined||f===undefined||t!==ht||f!==hf||
       ![t,f].every(pc=>scratchDead(pc,cold.a,temp.a)&&scratchDead(pc,temp.a,cold.a)))continue;
    const code=proto.code.slice();
    // Only redirect the outer branch's cold edge. If the cold packet also
    // has another entry, it must retain its original effect sequence.
    const delta=hot.pc-outer.pc-1;
    if(delta< -32768||delta>32767)continue;
    const coldBlock=cfg.blocks[cfg.blockOfPc.get(cold.pc)??-1];
    if(!coldBlock||coldBlock.startPc!==cold.pc||coldBlock.predecessors.length!==1||
       coldBlock.predecessors[0]!==from.id)continue;
    code[outer.pc]=encodeAd(Opcode.JUMP,0,delta);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=get(i.pc)?.originalPc??i.pc;
    return {...proto,code,instructions};
  }
  return proto;
}
