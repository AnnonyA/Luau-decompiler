import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {findCyclicComponents} from "../cfg/Cycles.js";
import {decodeCodeStream,type DecodedInstruction} from "./DecodedInstruction.js";
import {encodeAd,encodeE,isFallthrough,isFastCall,Opcode} from "./Opcode.js";
import {lineAt,type Prototype} from "./Prototype.js";

const copyable=new Set([Opcode.NOP,Opcode.MOVE,Opcode.GETTABLE,Opcode.GETTABLEKS,
  Opcode.LOADN,Opcode.LOADK,Opcode.JUMP]);
const signed=(n:number)=>n>=-32768&&n<=32767;
const selector=(op:Opcode)=>op===Opcode.JUMP||op===Opcode.JUMPIF||op===Opcode.JUMPIFNOT;

/** Keep multi-entry dispatchers structured by copying only the external
 * entry's linear record reload. Preserve the original reloads on every
 * recurrent path, and rejoin before the actual dispatcher body. */
export function splitExternalDispatchEntries(proto:Prototype):Prototype {
  const ops=proto.instructions, last=ops.at(-1);
  if(!last||isFallthrough(last.opcode)||proto.locals.length||proto.feedback.length||
    ops.length>4096||proto.code.length>12000||
    !ops.some(i=>i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEKS)||
    !ops.some(i=>i.jumpTarget!==undefined&&i.jumpTarget<i.pc)||
    ops.some(i=>i.jumpTarget===proto.code.length))return proto;
  const cfg=buildControlFlowGraph(proto), blocks=cfg.blocks;
  const pinned=new Set<number>();
  for(const op of ops)if(op.jumpTarget!==undefined&&
    (isFastCall(op.opcode)||op.opcode===Opcode.LOADB||op.opcode===Opcode.FINCONSTRUCT)){
    for(let pc=op.pc;pc<=op.jumpTarget;pc++)pinned.add(pc);
  }
  let attempts=0;
  for(const cycle of findCyclicComponents(cfg)){
    const inside=new Set(cycle);
    const external=(id:number)=>blocks[id]!.predecessors.filter(p=>!inside.has(p)&&!blocks[p]!.unreachable);
    const entries=cycle.filter(id=>external(id).length);
    if(entries.length!==3)continue;
    for(const head of entries){
      if(++attempts>12)return proto;
      const prefix=new Set<number>();
      let size=0, lookups=0, valid=true;
      for(const entry of entries){
        const path=new Set<number>();
        let at=entry;
        while(at!==head&&!prefix.has(at)){
          const block=blocks[at]!;
          if(!inside.has(at)||path.has(at)||block.successors.length!==1||
            block.instructions.some(i=>!copyable.has(i.opcode)||pinned.has(i.pc)||
              i.width===2&&pinned.has(i.pc+1))){
            valid=false;break;
          }
          size+=block.instructions.length;
          if(size>24){valid=false;break;}
          lookups+=block.instructions.filter(i=>i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEKS).length;
          path.add(at);at=block.successors[0]!;
        }
        if(!valid)break;
        for(const id of path)prefix.add(id);
      }
      if(!valid||lookups<2)continue;

      const fallthrough=new Map<number,number>(), branches=new Map<number,number>();
      for(const id of prefix)for(const pred of external(id)){
        const from=blocks[pred]!, op=from.instructions.at(-1);
        if(!op||pinned.has(op.pc)||pinned.has(op.pc+op.width-1)){
          valid=false;break;
        }
        if(from.branch===id){
          if(!selector(op.opcode)){valid=false;break;}
          branches.set(op.pc,id);
        }
        if(from.fallthrough===id){
          // Insertion after this instruction must not separate either
          // half of a split instruction or cross a fast-path landing.
          if(pinned.has(op.pc+op.width)){valid=false;break;}
          fallthrough.set(op.pc,id);
        }
      }
      if(!valid||!fallthrough.size||branches.size+fallthrough.size>8)continue;

      const slots:Array<{op:DecodedInstruction; pc:number; copy:boolean} |
        {next:number; pc:number; origin:number; copy:boolean}>=[];
      const regular=new Map<number,number>(), cloned=new Map<number,number>();
      let pc=0;
      const append=(op:DecodedInstruction,copy:boolean)=>{
        (copy?cloned:regular).set(op.pc,pc);slots.push({op,pc,copy});pc+=op.width;
      };
      for(const op of ops){
        append(op,false);
        const next=fallthrough.get(op.pc);
        if(next!==undefined)slots.push({next,pc:pc++,origin:op.pc,copy:true});
      }
      for(const id of [...prefix].sort((a,b)=>a-b)){
        const block=blocks[id]!;
        for(const op of block.instructions)append(op,true);
        if(block.instructions.at(-1)!.opcode!==Opcode.JUMP){
          slots.push({next:block.successors[0]!,pc:pc++,origin:block.instructions.at(-1)!.pc,copy:true});
        }
      }
      const address=(old:number,copy:boolean)=>{
        const id=cfg.blockOfPc.get(old);
        return copy&&id!==undefined&&prefix.has(id)?cloned.get(old):regular.get(old);
      };
      const words=new Uint32Array(pc);
      const origins=new Map<number,number>(), positions=new Map<number,number>();
      for(const slot of slots){
        const {pc,copy}=slot;
        if(!("op" in slot)){
          const to=address(blocks[slot.next]!.startPc,copy);
          if(to===undefined||!signed(to-pc-1)){valid=false;break;}
          words[pc]=encodeAd(Opcode.JUMP,0,to-pc-1);
          positions.set(pc,slot.origin);
          continue;
        }
        const op=slot.op, alternate=copy?undefined:branches.get(op.pc);
        positions.set(pc,op.pc);
        origins.set(pc,op.originalPc??op.pc);
        let word=op.rawWord;
        if(op.jumpTarget!==undefined){
          const to=address(alternate===undefined?op.jumpTarget:blocks[alternate]!.startPc,copy||alternate!==undefined);
          if(to===undefined){valid=false;break;}
          const delta=to-pc-1;
          if(isFastCall(op.opcode)||op.opcode===Opcode.FINCONSTRUCT){
            if(delta-1<0||delta-1>255){valid=false;break;}
            word=(word&0xffffff)|((delta-1)<<24);
          }else if(op.opcode===Opcode.LOADB){
            if(delta<0||delta>255){valid=false;break;}
            word=(word&0xffffff)|(delta<<24);
          }else if(op.opcode===Opcode.JUMPX)word=encodeE(op.opcode,delta);
          else{
            if(!signed(delta)){valid=false;break;}
            word=encodeAd(op.opcode,op.a,delta);
          }
        }
        words[pc]=word;
        if(op.width===2){words[pc+1]=op.aux!;positions.set(pc+1,op.pc+1);}
      }
      if(!valid)continue;
      const instructions=decodeCodeStream(words,proto.constants.length);
      for(const op of instructions)op.originalPc=origins.get(op.pc);
      const lines=proto.lineInfo&&Array.from({length:words.length},(_,p)=>lineAt(proto,positions.get(p)??p)??proto.lineDefined);
      return {...proto,code:words,instructions,lineInfo:lines?{
        lineGapLog2:0,deltas:new Uint8Array(words.length),
        absolute:Int32Array.from(lines.map((line,p)=>line-(lines[p-1]??0))),
      }:undefined};
    }
  }
  return proto;
}
