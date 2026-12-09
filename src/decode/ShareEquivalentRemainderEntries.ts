import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {CaptureType,encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Prove that split first and recurring remainder calculations reach the
 * same continuation with the same ordered operations and live values. */
export function shareEquivalentRemainderEntries(proto:Prototype):Prototype {
  if(proto.locals.length||proto.feedback.length||proto.instructions.length>4096||
      !proto.instructions.some(i=>i.opcode===Opcode.JUMPBACK))return proto;
  const cfg=buildControlFlowGraph(proto);
  const at=new Map(proto.instructions.map(i=>[i.pc,i]));
  const groups=new Map<string,typeof proto.instructions[number][]>();
  const pinned=new Set<number>(), refs=new Set<number>();
  for(const i of proto.instructions){
    if(i.capture?.type===CaptureType.REF)refs.add(i.capture.source);
    if(i.jumpTarget===undefined)continue;
    if(isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB)
      for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
    if(i.opcode!==Opcode.JUMPIFNOTLE)continue;
    const key=[i.a,i.aux,i.jumpTarget].join(":");
    const group=groups.get(key);
    if(group)group.push(i);else groups.set(key,[i]);
  }
  const dead=(entry:number,reg:number):boolean=>{
    if(refs.has(reg))return false;
    const first=cfg.blockOfPc.get(entry);
    if(first===undefined)return false;
    // A repeated truth test is not a second choice unless its register
    // was overwritten in between. Follow both outcomes of unknown tests.
    const work:[number,number,boolean][]=[[first,-1,false]], seen=new Set<string>();
    for(let n=0;n<work.length;n++){
      const [id,initial,value]=work[n]!;
      let fact=initial, known=value;
      const key=id+":"+fact+":"+Number(known)+":"+Number(n===0);
      if(seen.has(key))continue;
      if(seen.size>=440)return false;
      seen.add(key);
      const b=cfg.blocks[id]!;
      let handled=false;
      for(let j=0;j<b.instructions.length;j++){
        const i=b.instructions[j]!;
        if(n===0&&i.pc<entry)continue;
        if(i.uses.includes(reg))return false;
        if(openReadBarrier(i,reg)){
          const prior=b.instructions[j-1];
          if(i.opcode!==Opcode.CALL||!prior||prior.pc+prior.width!==i.pc||
              prior.a<=i.a||prior.a>reg||
              !((prior.opcode===Opcode.CALL&&prior.call?.resultCount==="multret")||
                (prior.opcode===Opcode.GETVARARGS&&prior.b===0)))return false;
        }
        if(i.defs.includes(reg)&&i.call?.resultCount!=="multret"&&
            !(i.opcode===Opcode.GETVARARGS&&i.b===0)){handled=true;break;}
        if(fact>=0&&(i.defs.includes(fact)||
            (i.call?.resultCount==="multret"&&i.a<=fact)||
            (i.opcode===Opcode.GETVARARGS&&i.b===0&&i.a<=fact)))fact=-1;
        if((i.opcode===Opcode.JUMPIF||i.opcode===Opcode.JUMPIFNOT)&&
            b.branch!==undefined&&b.fallthrough!==undefined){
          const yes=i.opcode===Opcode.JUMPIF;
          const subject=refs.has(i.a)?-1:i.a;
          if(fact!==i.a||known===yes)work.push([b.branch,subject,yes]);
          if(fact!==i.a||known!==yes)work.push([b.fallthrough,subject,!yes]);
          handled=true; break;
        }
      }
      if(!handled)for(const s of b.successors)work.push([s,fact,known]);
    }
    return true;
  };
  type Outcome={pc:number; regs:Map<number,string>; events:string[]} | {need:string} | undefined;
  const evaluate=(start:number,truth:Map<string,boolean>):Outcome=>{
    let pc=start;
    const regs=new Map<number,string>(), traces:string[]=[];
    const get=(r:number)=>regs.get(r)??"r"+r;
    const seen=new Set<number>();
    for(let n=0;n<52;n++){
      const i=at.get(pc);
      if(!i||pinned.has(pc)||seen.has(pc))return;
      seen.add(pc);
      const next=pc+i.width;
      switch(i.opcode){
        case Opcode.JUMP: if(i.jumpTarget===undefined)return; pc=i.jumpTarget; continue;
        case Opcode.NOP: break;
        case Opcode.MOVE:
          if(refs.has(i.a)||refs.has(i.b))return;
          regs.set(i.a,get(i.b));break;
        case Opcode.LOADK:
          if(refs.has(i.a)||proto.constants[i.constantIndex??-1]?.kind!=="number")return;
          regs.set(i.a,"k"+i.constantIndex);break;
        case Opcode.ADD: case Opcode.SUB: {
          if([i.a,i.b,i.c].some(r=>refs.has(r)))return;
          const expr=Opcode[i.opcode]+"("+get(i.b)+","+get(i.c)+")";
          traces.push(expr);regs.set(i.a,"event"+traces.length);break;
        }
        case Opcode.JUMPIF: case Opcode.JUMPIFNOT: case Opcode.JUMPIFNOTLE: {
          if(i.jumpTarget===undefined||refs.has(i.a))return;
          const cmp=i.opcode===Opcode.JUMPIFNOTLE;
          if(cmp&&(i.aux===undefined||refs.has(i.aux)))return;
          const expr=cmp?"le("+get(i.a)+","+get(i.aux!)+")":get(i.a);
          if(cmp)traces.push(expr);
          const take=(!cmp&&expr.startsWith("k"))?true:truth.get(cmp ? expr+"#"+traces.length : expr);
          if(take===undefined)return {need:cmp ? expr+"#"+traces.length : expr};
          pc=(i.opcode===Opcode.JUMPIF?take:!take)?i.jumpTarget:next;
          continue;
        }
        default: return {pc,regs,events:traces};
      }
      pc=next;
    }
  };
  for(const group of groups.values()){
    if(group.length!==2)continue;
    const owners=group.map(i=>cfg.blocks[cfg.blockOfPc.get(i.pc)??-1]);
    if(owners.some((b,n)=>!b||b.unreachable||b.startPc!==group[n]!.pc||
        b.instructions.length!==1||pinned.has(group[n]!.pc+1)||pinned.has(group[n]!.pc)))continue;
    const recurrent=owners.map((b,n)=>b!.predecessors.some(id=>{
      const last=cfg.blocks[id]!.instructions.at(-1);
      return last?.opcode===Opcode.JUMPBACK&&last.jumpTarget===group[n]!.pc;
    }));
    if(recurrent[0]===recurrent[1])continue;
    const [cold,hot]=recurrent[0]?[group[1]!,group[0]!]:[group[0]!,group[1]!];
    let fuel=80;
    const memo=new Map<string,boolean>();
    const prove=(truth:Map<string,boolean>):boolean=>{
      if(--fuel<0)return false;
      const a=evaluate(cold.pc+cold.width,truth), b=evaluate(hot.pc+hot.width,truth);
      if(!a||!b)return false;
      for(const o of [a,b])if("need" in o){
        for(const v of [false,true]){const next=new Map(truth);next.set(o.need,v);if(!prove(next))return false;}
        return true;
      }
      if("need" in a||"need" in b||a.pc!==b.pc||
          a.events.length===0||a.events.join("|")!==b.events.join("|"))return false;
      for(const r of new Set([...a.regs.keys(),...b.regs.keys()])){
        if((a.regs.get(r)??"r"+r)===(b.regs.get(r)??"r"+r))continue;
        const key=a.pc+":"+r;
        let can=memo.get(key);
        if(can===undefined){can=dead(a.pc,r);memo.set(key,can);}
        if(!can)return false;
      }
      return true;
    };
    if(!prove(new Map()))continue;
    const offset=hot.pc-cold.pc-1;
    if(offset < -32768||offset>32767)continue;
    const code=proto.code.slice();
    code[cold.pc]=encodeAd(Opcode.JUMP,0,offset);
    code[cold.pc+1]=encodeAd(Opcode.NOP,0,0);
    const source=new Map(proto.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const i of instructions)i.originalPc=source.get(i.pc);
    return {...proto,code,instructions};
  }
  return proto;
}

function openReadBarrier(i:Prototype["instructions"][number],r:number):boolean{
  return (i.call?.argumentCount==="multret"&&i.a<r)||
    (i.opcode===Opcode.SETLIST&&i.c===0&&i.b<=r)||
    (i.opcode===Opcode.RETURN&&i.b===0&&i.a<=r);
}
