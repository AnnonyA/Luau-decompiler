import {buildControlFlowGraph,type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {CaptureType,encodeAbc,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Two first-trip routes can execute the same counter/test packet but
 * materialize its false value along different adapters. When both
 * adapters set the same value and go to the same work, let both entries
 * use the repeated packet without bypassing its operations. */
export function shareFirstRepeatTruthLanes(
  p:Prototype, knownTruth:(p:Prototype,pc:number,register:number)=>boolean|undefined,
):Prototype {
  if(p.locals.length||p.feedback.length||p.instructions.length>2600||
     !p.instructions.some(i=>i.opcode===Opcode.JUMPXEQKN))return p;
  const cfg=buildControlFlowGraph(p);
  const setupOps=new Set([Opcode.LOADK,Opcode.LOADN,Opcode.ADD,Opcode.ADDK,Opcode.MOD,Opcode.MODK]);
  const same=(a:DecodedInstruction,b:DecodedInstruction)=>a.rawWord===b.rawWord&&a.aux===b.aux;
  const truth=(b:BasicBlock,register:number):number|undefined=>{
    const first=b.instructions[0],last=b.instructions.at(-1);
    if(!first||first.opcode!==Opcode.LOADB||first.a!==register||first.b!==0||
       b.successors.length!==1||b.instructions.slice(1).some(i=>i.opcode!==Opcode.NOP&&i!==last)||
       last!==first&&last?.opcode!==Opcode.JUMP&&last?.opcode!==Opcode.NOP)return;
    let target=b.successors[0]!;
    const seen=new Set<number>();
    for(let k=0;k<4;k++){
      if(seen.has(target))return;
      seen.add(target);
      const q=cfg.blocks[target]!;
      const i=q.instructions.at(-1);
      if(q.instructions.length===1&&i?.a===register&&(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)){
        const next=i.opcode===Opcode.JUMPIF?q.fallthrough:q.branch;
        if(next===undefined)return;
        target=next;continue;
      }
      if(q.successors.length===1&&q.instructions.every(i=>i.opcode===Opcode.NOP||i.opcode===Opcode.JUMP)){
        target=q.successors[0]!;continue;
      }
      return target;
    }
  };
  const captured=new Set(p.instructions.flatMap(i=>
    i.capture?.type===CaptureType.REF?[i.capture.source]:[]));
  const unsigned=(i:DecodedInstruction)=>{
    if(i.opcode===Opcode.LOADN)return true;
    if(i.opcode!==Opcode.LOADK||i.constantIndex===undefined)return false;
    return p.constants[i.constantIndex]?.kind==="number";
  };
  const isNumericSetup=(choose:BasicBlock,prefix:readonly DecodedInstruction[]):boolean=>{
    const numeric=new Set<number>();
    for(const i of choose.instructions){
      if(i.call||isFastCall(i.opcode)||i.opcode===Opcode.NATIVECALL||
         i.opcode===Opcode.GETVARARGS&&i.b===0)numeric.clear();
      for(const r of i.defs)numeric.delete(r);
      if(unsigned(i)&&!captured.has(i.a))numeric.add(i.a);
    }
    for(const i of prefix){
      if(captured.has(i.a)||i.uses.some(r=>!numeric.has(r)))return false;
      if(i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADN){if(!unsigned(i))return false;}
      else if(i.opcode===Opcode.ADDK||i.opcode===Opcode.MODK){
        if(i.constantIndex===undefined||p.constants[i.constantIndex]?.kind!=="number")return false;
      }
      numeric.add(i.a);
    }
    return true;
  };
  const shortWindows=p.instructions.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?
    [[i.pc,i.jumpTarget] as const]:[]);
  const code=p.code.slice();
  let focus:{start:number;register:number}|undefined;
  search: for(const choose of cfg.blocks){
    if(choose.unreachable||choose.successors.length!==2)continue;
    const selector=choose.instructions.at(-1);
    if(selector?.opcode!==Opcode.JUMPIF&&selector?.opcode!==Opcode.JUMPIFNOT)continue;
    for(const [shortId,otherId] of [choose.successors,[...choose.successors].reverse()]){
      const short=cfg.blocks[shortId!]!,other=cfg.blocks[otherId!]!;
      if(shortWindows.some(([lo,hi])=>lo<=short.startPc&&short.startPc<=hi)||short.predecessors.length!==1||other.predecessors.length!==1||
         short.branch===undefined||short.fallthrough===undefined||other.instructions.length!==2||
         other.instructions[1]?.opcode!==Opcode.JUMP||other.successors.length!==1||short.instructions.length<4||
         short.instructions.length>7)continue;
      const repeated=cfg.blocks[other.successors[0]!]!;
      const ends=short.instructions.at(-1),again=repeated.instructions.at(-1);
      if(repeated.predecessors.length<2||ends?.opcode!==Opcode.JUMPXEQKN||again?.opcode!==ends.opcode||
         ends.a!==again.a||ends.aux!==again.aux||short.branch!==repeated.branch||
         short.fallthrough===repeated.fallthrough||repeated.fallthrough===undefined)continue;
      const prefix=short.instructions.slice(0,-1), copy=[other.instructions[0]!,...repeated.instructions.slice(0,-1)];
      if(prefix[0]?.opcode!==Opcode.LOADK||prefix.length!==copy.length||
         !prefix.every((i,n)=>setupOps.has(i.opcode)&&same(i,copy[n]!))||
         !isNumericSetup(choose,prefix))continue;
      const shortFalse=cfg.blocks[short.fallthrough]!, repeatFalse=cfg.blocks[repeated.fallthrough]!;
      const register=shortFalse.instructions[0]?.a;
      if(register===undefined||captured.has(register))continue;
      const firstTarget=truth(shortFalse,register),repeatTarget=truth(repeatFalse,register);
      if(firstTarget===undefined||firstTarget!==repeatTarget)continue;
      // Require a return to the repeated work, not just an unrelated shared
      // suffix. This proof never threads a real native polling instruction.
      const pending=[firstTarget],seen=new Set<number>();
      let back=false;
      for(let n=0;n<pending.length&&seen.size<32;n++){
        const id=pending[n]!;
        if(id===repeated.id){back=true;break;}
        if(seen.has(id)||id===choose.id||id===short.id||id===other.id)continue;
        seen.add(id);
        pending.push(...cfg.blocks[id]!.successors);
      }
      const offset=other.startPc-short.startPc-1;
      if(!back||offset< -32768||offset>32767)continue;
      code[short.startPc]=encodeAd(Opcode.JUMP,0,offset);
      focus={start:repeated.startPc,register};
      break search;
    }
  }
  if(!focus)return p;
  const old=new Map(p.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const reload=():Prototype=>{
    const instructions=decodeCodeStream(code,p.constants.length);
    for(const i of instructions)i.originalPc=old.get(i.pc);
    return {...p,code:code.slice(),instructions};
  };
  let rebuilt=reload();
  for(let lap=0;lap<4;lap++){
    const g=buildControlFlowGraph(rebuilt),center=g.blockOfPc.get(focus.start);
    if(center===undefined)break;
    const reach=(reverse:boolean)=>{
      const pending=[center],seen=new Set<number>();
      while(pending.length&&seen.size<64){
        const id=pending.pop()!;
        if(seen.has(id)||g.blocks[id]!.unreachable)continue;
        seen.add(id);pending.push(...(reverse?g.blocks[id]!.predecessors:g.blocks[id]!.successors));
      }
      return pending.length?undefined:seen;
    };
    const forward=reach(false),back=reach(true);
    const loop=new Set<number>();
    if(!forward||!back){
      // Bound the diagnostic without treating a larger function as a
      // reason to fold an unrelated truth branch.
      const todo=[center],visited=new Set<number>();
      while(todo.length&&visited.size<36){
        const id=todo.pop()!;
        if(visited.has(id)||g.blocks[id]!.unreachable)continue;
        visited.add(id);
        for(const to of g.blocks[id]!.successors){
          if(to===center)loop.add(id);
          else if(g.blocks[to]!.startPc>=focus.start&&g.blocks[to]!.startPc<focus.start+80)todo.push(to);
        }
      }
      if(!loop.size)break;
      for(const from of visited){
        const queue=[from],reached=new Set<number>();
        while(queue.length&&reached.size<=visited.size){
          const id=queue.pop()!;
          if(id===center){loop.add(from);break;}
          if(!visited.has(id)||reached.has(id))continue;
          reached.add(id);queue.push(...g.blocks[id]!.successors);
        }
      }
    }else for(const id of forward)if(back.has(id))loop.add(id);
    let changed=false;
    for(const id of loop){
      const block=g.blocks[id]!,i=block.instructions.at(-1);
      if(!i||shortWindows.some(([lo,hi])=>lo<=i.pc&&i.pc<=hi))continue;
      if(i.a===focus.register&&(i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)){
        const value=knownTruth(rebuilt,i.pc,focus.register);
        if(value===undefined)continue;
        if(value!==(i.opcode===Opcode.JUMPIF))code[i.pc]=encodeAbc(Opcode.NOP,0,0,0);
        else code[i.pc]=encodeAd(Opcode.JUMP,0,i.d);
        changed=true;
      }else if(i.opcode===Opcode.JUMP&&block.successors.length===1){
        const dst=g.blocks[block.successors[0]!]!,test=dst.instructions[0];
        if(!test||test.a!==focus.register||shortWindows.some(([lo,hi])=>lo<=test.pc&&test.pc<=hi)||
           (test.opcode!==Opcode.JUMPIF&&test.opcode!==Opcode.JUMPIFNOT))continue;
        const value=knownTruth(rebuilt,i.pc,focus.register);
        if(value===undefined)continue;
        const target=value===(test.opcode===Opcode.JUMPIF)?test.jumpTarget:test.pc+test.width;
        if(target===undefined||target===i.pc||target===test.pc)continue;
        const offset=target-i.pc-1;
        if(offset< -32768||offset>32767)continue;
        code[i.pc]=encodeAd(Opcode.JUMP,0,offset);changed=true;
      }
    }
    if(!changed)break;
    rebuilt=reload();
  }
  return rebuilt;
}
