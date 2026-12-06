import {buildControlFlowGraph} from "../cfg/ControlFlowGraph.js";
import {findCyclicComponents} from "../cfg/Cycles.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAd, isFallthrough, isFastCall, Opcode} from "./Opcode.js";
import {lineAt, type Prototype} from "./Prototype.js";

const copyable=new Set([
  Opcode.NOP, Opcode.MOVE, Opcode.LOADN, Opcode.LOADK, Opcode.LOADNIL,
  Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.JUMP, Opcode.JUMPIF, Opcode.JUMPIFNOT,
]);

/** Split one outside edge from a two-entry cycle. Copy only its acyclic
 * prefix up to the other entry, so all paths still execute their own
 * lookups and carry their own register values into the common header. */
export function separateCycleEntry(proto:Prototype):Prototype {
  const ops=proto.instructions, tail=ops.at(-1);
  if(!tail||isFallthrough(tail.opcode)||proto.locals.length||proto.feedback.length||
    ops.length>4096||ops.some(i=>i.jumpTarget===proto.code.length)||
    !ops.some(i=>i.jumpTarget!==undefined&&i.jumpTarget<i.pc))return proto;
  const cfg=buildControlFlowGraph(proto);
  const pinned=new Set<number>();
  for(const i of ops){
    if(i.jumpTarget===undefined||!(isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT))continue;
    for(let pc=i.pc;pc<=i.jumpTarget;pc++)pinned.add(pc);
  }
  const signed=(n:number)=>n>=-32768&&n<=32767;
  for(const component of findCyclicComponents(cfg)){
    const inside=new Set(component);
    const external=(id:number)=>cfg.blocks[id]!.predecessors.filter(p=>!inside.has(p)&&!cfg.blocks[p]!.unreachable);
    const entries=component.filter(id=>external(id).length);
    if(entries.length!==2)continue;
    for(const hot of entries){
      const [outside,...other]=external(hot);
      const head=entries.find(id=>id!==hot)!;
      if(outside===undefined||other.length)continue;
      const edge=cfg.blocks[outside]!.instructions.at(-1);
      if(!edge||pinned.has(edge.pc)||edge.jumpTarget!==cfg.blocks[hot]!.startPc||
        edge.opcode!==Opcode.JUMPIF&&edge.opcode!==Opcode.JUMPIFNOT&&edge.opcode!==Opcode.JUMP)continue;
      const prefix=new Set<number>(), visiting=new Set<number>();
      let total=0;
      const prove=(id:number):boolean=>{
        if(id===head)return true;
        if(visiting.has(id)||!inside.has(id))return false;
        if(prefix.has(id))return true;
        const block=cfg.blocks[id]!;
        total+=block.instructions.length;
        if(total>24||block.successors.length===0||block.instructions.some(i=>
          !copyable.has(i.opcode)||pinned.has(i.pc)||i.width===2&&pinned.has(i.pc+1)))return false;
        visiting.add(id);
        if(!block.successors.every(prove))return false;
        visiting.delete(id);
        prefix.add(id);
        return true;
      };
      if(!prove(hot))continue;
      // This pass is for a dispatcher whose path owns a table lookup.
      // Leave scalar argument staging to the dedicated call-entry passes:
      // cloning a MOVE-only lane adds a third copy before the shared call,
      // including when the alternate entry must keep a distinct poll.
      if(![...prefix].some(id=>cfg.blocks[id]!.instructions.some(i=>
        i.opcode===Opcode.GETTABLE||i.opcode===Opcode.GETTABLEKS)))continue;
      const order=[hot,...[...prefix].filter(id=>id!==hot).sort((a,b)=>a-b)];
      const cloned=new Map<number,number>();
      let size=proto.code.length;
      for(const id of order){
        const b=cfg.blocks[id]!;
        cloned.set(id,size);
        size+=b.endPc-b.startPc+(b.fallthrough===undefined?0:1);
      }
      const code=new Uint32Array(size);
      code.set(proto.code);
      const origins=new Map(ops.map(i=>[i.pc,i.pc]));
      const destination=(id:number)=>id===head?cfg.blocks[head]!.startPc:cloned.get(id);
      const reroute=cloned.get(hot)!-edge.pc-1;
      if(!signed(reroute))continue;
      code[edge.pc]=encodeAd(edge.opcode,edge.a,reroute);
      let ok=true;
      for(const id of order){
        const block=cfg.blocks[id]!;
        let pc=cloned.get(id)!;
        for(const i of block.instructions){
          origins.set(pc,i.pc);
          if(i.jumpTarget!==undefined){
            const target=block.branch===undefined?undefined:destination(block.branch);
            if(target===undefined||!signed(target-pc-1)){ok=false;break;}
            code[pc]=encodeAd(i.opcode,i.a,target-pc-1);
          }else code[pc]=i.rawWord;
          if(i.width===2){code[pc+1]=i.aux!;origins.set(pc+1,i.pc+1);}
          pc+=i.width;
        }
        if(!ok)break;
        if(block.fallthrough!==undefined){
          const target=destination(block.fallthrough);
          if(target===undefined||!signed(target-pc-1)){ok=false;break;}
          code[pc]=encodeAd(Opcode.JUMP,0,target-pc-1);
          origins.set(pc,block.instructions.at(-1)!.pc);
        }
      }
      if(!ok)continue;
      const originalPc=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
      const instructions=decodeCodeStream(code,proto.constants.length);
      for(const i of instructions)i.originalPc=originalPc.get(origins.get(i.pc)??-1);
      const lines=proto.lineInfo&&Array.from({length:size},(_,pc)=>lineAt(proto,origins.get(pc)??pc)??proto.lineDefined);
      return {...proto,code,instructions,lineInfo:lines?{
        lineGapLog2:0,deltas:new Uint8Array(size),
        absolute:Int32Array.from(lines.map((line,pc)=>line-(lines[pc-1]??0))),
      }:undefined};
    }
  }
  return proto;
}
