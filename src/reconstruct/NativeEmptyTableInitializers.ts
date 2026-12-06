import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Statement} from "../ast/Ast.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

function primitive(p:Prototype,i:DecodedInstruction):unknown {
  switch(i.opcode){
    case Opcode.LOADN:return i.d;
    case Opcode.LOADB:return i.c===0?i.b!==0:undefined;
    case Opcode.LOADK:case Opcode.LOADKX:{
      const k=p.constants[i.constantIndex??-1];
      return k?.kind==="string"||k?.kind==="number"||k?.kind==="boolean"?k.value:undefined;
    }
    default:return undefined;
  }
}

/** Preserve a separately allocated empty table and its following native
 * writes when cleanup fused them into a list of literal fields. An actual
 * reserved record template or same-line syntax is not this source shape. */
export function recoverNativeEmptyTableInitializers(ast:Chunk,raw:BytecodeModule,protectedInitializers?:ReadonlySet<Statement>):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const indices=new WeakMap<Prototype,Map<number,number>>();
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||protectedInitializers?.has(decl)||decl.names.length!==1||decl.values.length!==1||b.declarationIndex!==0||
      !isValidIdentifier(b.name)||!b.reads.length||decl.types?.some(Boolean))continue;
    const t=decl.values[0];
    if(t?.kind!=="table"||!t.nativeTableSite||!t.fields.length||t.fields.length>8||t.templateKeys)continue;
    const site=t.nativeTableSite,p=raw.prototypes[site.ownerProtoId];
    if(!p?.lineInfo)continue;
    const code=p.instructions;
    let byPc=indices.get(p);
    if(!byPc){
      byPc=new Map();
      for(const [index,op] of code.entries())if(!byPc.has(op.pc))byPc.set(op.pc,index);
      indices.set(p,byPc);
    }
    const at=byPc.get(site.pc)??-1,alloc=code[at];
    if(alloc?.opcode!==Opcode.NEWTABLE||alloc.a!==site.register||alloc.b!==0||alloc.aux!==0)continue;
    const block=b.scope.statements,offset=block.indexOf(decl);
    if(offset<0)continue;
    const seen=new Set<string>(),writes:Statement[]=[];
    let line=lineAt(p,alloc.pc),cursor=at+1;
    if(!line)continue;
    for(const f of t.fields){
      const load=code[cursor],write=code[cursor+1];
      const name=f.name??(f.key?.kind==="literal"?f.key.value:undefined);
      if(typeof name!=="string"||!isValidIdentifier(name)||f.list||seen.has(name)||f.value.kind!=="literal"||
        f.value.value===null||typeof f.value.value==="number"&&!Number.isFinite(f.value.value)||
        !load||!write||load.a!==alloc.a+1||write.opcode!==Opcode.SETTABLEKS||write.a!==load.a||write.b!==alloc.a||
        !Object.is(primitive(p,load),f.value.value))break;
      const k=p.constants[write.constantIndex??-1],next=lineAt(p,load.pc);
      if(k?.kind!=="string"||k.value!==name||!next||next<=line||lineAt(p,write.pc)!==next)break;
      line=next;seen.add(name);cursor+=2;
      writes.push({kind:"assign",targets:[{kind:"property",object:{kind:"identifier",name:b.name},name}],values:[f.value]});
    }
    if(writes.length!==t.fields.length||code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>alloc.pc&&i.jumpTarget<=code[cursor-1]!.pc))continue;
    if(p.locals.some(l=>l.register===alloc.a&&l.startPc<=code[cursor-1]!.pc&&l.endPc>alloc.pc&&l.startPc>alloc.pc+alloc.width))continue;
    decl.values[0]={...t,fields:[]};
    block.splice(offset+1,0,...writes);
  }
  return ast;
}
