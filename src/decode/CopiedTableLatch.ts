import {buildControlFlowGraph,type BasicBlock} from "../cfg/ControlFlowGraph.js";
import {decodeCodeStream} from "./DecodedInstruction.js";
import {encodeAd,isFastCall,Opcode} from "./Opcode.js";
import type {Prototype} from "./Prototype.js";

/** The first lookup can be cloned on one ordinary entry to a repeated table
 * walk. Use the real latch test only if the lookup, both ordered destinations
 * and the interruption boundary all stay the same. In particular, a table
 * read may invoke an arbitrary __index, so don't reuse or speculate the value. */
export function rejoinCopiedTableLatch(proto:Prototype):Prototype {
  const ops=proto.instructions;
  if(proto.locals.length||proto.feedback.length||ops.length>4096||
     !ops.some(i=>i.opcode===Opcode.JUMPBACK)||!ops.some(i=>i.opcode===Opcode.GETTABLE))return proto;
  const cfg=buildControlFlowGraph(proto);
  const windows=ops.flatMap(i=>i.jumpTarget!==undefined&&
    (isFastCall(i.opcode)||i.opcode===Opcode.LOADB||i.opcode===Opcode.FINCONSTRUCT)?
    [[i.pc,i.jumpTarget] as const]:[]);
  const pinned=(pc:number)=>windows.some(([a,b])=>a<=pc&&pc<=b);
  const block=(id:number|undefined)=>id===undefined?undefined:cfg.blocks[id];
  const truth=(op:Opcode)=>op===Opcode.JUMPIF||op===Opcode.JUMPIFNOT;
  const ordinary=(id:number|undefined)=>{
    for(let n=0;id!==undefined&&n<8;n++){
      const b=cfg.blocks[id]!;
      if(b.unreachable)return;
      const first=b.instructions[0];
      if(b.instructions.length!==1||first?.opcode!==Opcode.JUMP)return id;
      if(pinned(first.pc))return;
      id=b.branch;
    }
  };
  const packet=(b:BasicBlock)=>{
    const [read,test]=b.instructions;
    if(b.instructions.length!==2||read?.opcode!==Opcode.GETTABLE||
       !test||test.a!==read.a||!truth(test.opcode)||pinned(read.pc)||pinned(test.pc))return;
    const yes=ordinary(b.branch), no=ordinary(b.fallthrough);
    if(yes===undefined||no===undefined||yes===no)return;
    return {read,test,yes,no};
  };
  let changed:Uint32Array|undefined;
  for(const entry of cfg.blocks){
    const selector=entry.instructions.at(-1);
    if(entry.unreachable||!selector||!truth(selector.opcode)||pinned(selector.pc))continue;
    const choose=[block(entry.fallthrough),block(entry.branch)];
    for(const reverse of [0,1]){
      const copy=choose[reverse], home=choose[1-reverse];
      if(!copy||!home||copy===home||copy.predecessors.length!==1||copy.predecessors[0]!==entry.id)continue;
      const a=packet(copy), b=packet(home);
      if(!a||!b||a.read.rawWord!==b.read.rawWord||a.read.aux!==b.read.aux||
         a.test.opcode!==b.test.opcode||a.yes!==b.yes||a.no!==b.no)continue;
      const latch=home.predecessors.map(id=>cfg.blocks[id]!).filter(p=>
        !p.unreachable&&p.branch===home.id&&p.instructions.at(-1)?.opcode===Opcode.JUMPBACK);
      if(latch.length!==1||latch[0]===entry||latch[0]===copy)continue;
      const offset=home.startPc-selector.pc-1;
      if(offset < -32768 || offset > 32767)continue;
      changed??=proto.code.slice();
      changed[selector.pc]=encodeAd(Opcode.JUMP,0,offset);
      break;
    }
  }
  if(!changed)return proto;
  const origins=new Map(ops.map(i=>[i.pc,i.originalPc??i.pc]));
  const instructions=decodeCodeStream(changed,proto.constants.length);
  for(const i of instructions)i.originalPc=origins.get(i.pc)??i.pc;
  return {...proto,code:changed,instructions};
}
