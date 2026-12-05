import type {Block,Expression} from '../ast/Ast.js';
import type {DecodedInstruction} from '../decode/DecodedInstruction.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule,type Prototype} from '../decode/Prototype.js';

type CreationSite={ownerProtoId:number;pc:number};
export interface LifetimeSource {raw:BytecodeModule;normalized:BytecodeModule}
const arithmetic=new Map<Op,string>([
  [Op.ADD,'+'],[Op.ADDK,'+'],[Op.SUB,'-'],[Op.SUBK,'-'],[Op.SUBRK,'-'],[Op.MUL,'*'],[Op.MULK,'*'],
  [Op.DIV,'/'],[Op.DIVK,'/'],[Op.DIVRK,'/'],[Op.MOD,'%'],[Op.MODK,'%'],[Op.POW,'^'],[Op.POWK,'^'],
  [Op.IDIV,'//'],[Op.IDIVK,'//'],
]);
const loads=new Set([Op.LOADN,Op.LOADK,Op.LOADKX,Op.LOADNIL,Op.LOADB]);

function prototypeAt(source:LifetimeSource,site:CreationSite):Prototype|undefined {
  const parent=source.raw.prototypes[site.ownerProtoId];
  const normalized=source.normalized.prototypes[site.ownerProtoId]?.instructions.find(i=>i.pc===site.pc);
  if(!parent||!normalized)return;
  const creation=parent.instructions.find(i=>i.pc===(normalized.originalPc??normalized.pc));
  if(creation?.opcode===Op.NEWCLOSURE)return source.raw.prototypes[parent.childProtoIds[creation.d]!];
  if(creation?.opcode===Op.DUPCLOSURE){
    const k=parent.constants[creation.d];
    return k?.kind==='closure'?source.raw.prototypes[k.protoId]:undefined;
  }
}

function terminalMatches(value:Expression,i:DecodedInstruction,p:Prototype):boolean {
  while(value.kind==='paren')value=value.expression;
  if(value.kind==='binary')return arithmetic.get(i.opcode)===value.op;
  if(value.kind==='unary')return i.opcode===Op.MINUS&&value.op==='-';
  if(value.kind==='identifier')return i.opcode===Op.MOVE;
  if(value.kind!=='literal')return false;
  if(i.opcode===Op.LOADN)return typeof value.value==='number'&&Object.is(i.d,value.value);
  if(i.opcode===Op.LOADNIL)return value.value===null;
  if(i.opcode===Op.LOADB)return i.c===0&&(i.b===0||i.b===1)&&value.value===(i.b===1);
  if(i.opcode===Op.LOADK||i.opcode===Op.LOADKX){
    const k=p.constants[i.constantIndex??i.d];
    return k?.kind==='number'&&Object.is(value.value,k.value);
  }
  return false;
}

/** Without a debug-local table, retain a scalar frame only if every native
 * line ends in the next dedicated register and no later line overwrites it.
 * Higher registers on that line are temporary. The AST must represent
 * exactly one scalar local per installed value and the same fixed return.
 * This proves the lifetime of the original cells, even if an arithmetic
 * operand invokes a metamethod. It does not assume the operands are numeric. */
export function hasNativeScalarFrame(body:Block,parameters:number,site:CreationSite|undefined,source:LifetimeSource|undefined):boolean {
  if(!source||!site||parameters>16)return false;
  const p=prototypeAt(source,site);
  if(!p?.lineInfo||p.locals.length||p.numUpvalues||p.isVararg||p.numParams!==parameters||
     p.maxStackSize>225||p.instructions.length>1900)return false;
  const ret=body.statements.at(-1);
  if(ret?.kind!=='return'||ret.values.length<1||ret.values.length>12)return false;
  const declarations=body.statements.slice(0,-1);
  if(declarations.length+parameters>190)return false;
  const packets:DecodedInstruction[][]=[];
  let line=-1;
  for(const i of p.instructions){
    const origin=lineAt(p,i.pc);
    if(origin===undefined||origin<line||i.jumpTarget!==undefined)return false;
    if(origin!==line){line=origin;packets.push([]);}
    packets.at(-1)!.push(i);
  }
  if(packets.length!==declarations.length+1)return false;
  const np=source.normalized.prototypes[p.id],pcs=np&&new Map(np.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  for(let n=0;n<declarations.length;n++){
    const statement=declarations[n]!,packet=packets[n]!,end=packet.at(-1),slot=parameters+n;
    if(statement.kind!=='local'||statement.names.length!==1||statement.values.length!==1||
       !end||end.a!==slot||!terminalMatches(statement.values[0]!,end,p))return false;
    const def=statement.definition;
    if(def&&(def.prototypeId!==p.id||def.register!==slot||pcs?.get(def.pc)!==end.pc))return false;
    const temps=new Set<number>();
    for(const [j,i] of packet.entries()){
      if(i.defs.length!==1||i.defs[0]!==i.a||
         !(arithmetic.has(i.opcode)||loads.has(i.opcode)||i.opcode===Op.MINUS||i.opcode===Op.MOVE)||
         (i.opcode===Op.LOADB&&i.c!==0)||
         i.uses.some(r=>r>=slot&&!temps.has(r)))return false;
      if(i.a<slot||(j!==packet.length-1&&i.a===slot))return false;
      temps.add(i.a);
    }
  }
  const tail=packets.at(-1)!,nativeReturn=tail.at(-1),start=parameters+declarations.length;
  if(nativeReturn?.opcode!==Op.RETURN||nativeReturn.a!==start||nativeReturn.b!==ret.values.length+1||
     tail.length!==ret.values.length+1)return false;
  return tail.slice(0,-1).every((i,j)=>i.opcode===Op.MOVE&&i.a===start+j&&i.b<start);
}
