import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {findCyclicComponents} from "../cfg/Cycles.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** Send first entry through the existing repeated lane only where both sides
 * execute the same ordered scalar loads and ordinary jump adapters.
 * Different values, cell operations, lookups, calls and polls are barriers. */
export function rejoinPureSharedEntryPackets(p:Prototype):Prototype {
  const ops=p.instructions;
  if(p.locals.length||p.feedback.length||ops.length>2250)return p;
  const cfg=buildControlFlowGraph(p);
  const components=findCyclicComponents(cfg);
  if(!components.length)return p;
  const cycle=new Map<number,number>();
  components.forEach((c,n)=>c.forEach(id=>cycle.set(id,n)));
  const pin=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.FINCONSTRUCT||i.opcode===Opcode.LOADB&&i.c!==0)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const pinned=(pc:number)=>pin.some(([a,b])=>a<=pc&&pc<=b);
  const packets=(entry:number)=>{
    const cuts=new Map<number,{words:number[];blocks:number[]}>();
    const words:number[]=[], blocks:number[]=[];
    let id=entry;
    for(let n=0;n<7&&!blocks.includes(id);n++){
      cuts.set(id,{words:[...words],blocks:[...blocks]});
      const b=cfg.blocks[id]!;
      if(b.unreachable||b.successors.length!==1||b.instructions.length>8)break;
      const needed:number[]=[];
      let valid=true;
      for(const i of b.instructions){
        if(pinned(i.pc)){valid=false;break;}
        if(i.opcode===Opcode.JUMP||i.opcode===Opcode.NOP)continue;
        if(i.opcode!==Opcode.LOADN&&i.opcode!==Opcode.LOADK&&i.opcode!==Opcode.LOADKX&&
           i.opcode!==Opcode.LOADNIL&&i.opcode!==Opcode.MOVE&&!(i.opcode===Opcode.LOADB&&i.c===0)){
          valid=false;break;
        }
        needed.push(i.rawWord);
        if(i.aux!==undefined)needed.push(i.aux);
      }
      if(!valid||words.length+needed.length>16)break;
      words.push(...needed);
      blocks.push(id);id=b.successors[0]!;
    }
    return cuts;
  };
  let code:Uint32Array|undefined;
  for(const b of cfg.blocks){
    const s=b.instructions.at(-1);
    if(b.unreachable||cycle.has(b.id)||!s||s.opcode!==Opcode.JUMPIF&&s.opcode!==Opcode.JUMPIFNOT||
       b.branch===undefined||b.fallthrough===undefined||pinned(s.pc))continue;
    const a=packets(b.branch), c=packets(b.fallthrough);
    for(const [tail,x] of a){
      const y=c.get(tail), loop=cycle.get(tail);
      if(!y||loop===undefined||x.words.length<1||x.words.length!==y.words.length||
         !x.words.every((word,n)=>word===y.words[n]))continue;
      const l=x.blocks.some(id=>cycle.get(id)===loop), r=y.blocks.some(id=>cycle.get(id)===loop);
      if(l===r)continue;
      const route=cfg.blocks[l?b.branch:b.fallthrough]!;
      const offset=route.startPc-s.pc-1;
      if(offset< -32768||offset>32767)continue;
      code??=p.code.slice();code[s.pc]=encodeAd(Opcode.JUMP,0,offset);break;
    }
  }
  if(!code)return p;
  const origins=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(code,p.constants.length);
  instructions.forEach(i=>{i.originalPc=origins.get(i.pc);});
  return {...p,code,instructions};
}
