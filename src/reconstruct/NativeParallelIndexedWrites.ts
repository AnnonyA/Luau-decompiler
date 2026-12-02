import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";

const arithmetic=new Map<Opcode,string>([
  [Opcode.ADD,"+"],[Opcode.ADDK,"+"],[Opcode.SUB,"-"],[Opcode.SUBK,"-"],
  [Opcode.MUL,"*"],[Opcode.MULK,"*"],[Opcode.DIV,"/"],[Opcode.DIVK,"/"],
]);
const fromRegister=new Set<Opcode>([Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV]);
const literal=(raw:Prototype,op:DecodedInstruction):unknown=>{
  const k=raw.constants[op.constantIndex??-1];
  return op.opcode===Opcode.LOADN?op.d:op.opcode===Opcode.LOADNIL?null:
    op.opcode===Opcode.LOADB&&op.c===0?op.b!==0:
      op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX?k?.kind==="nil"?null:k&&"value" in k?k.value:undefined:
      undefined;
};

/** Lua snapshots indexed assignment operands before its writes. Recover a
 * shared native index when it was numerically updated beside the table
 * store, and the raw STORE is followed by MOVE to the same source local. */
export function recoverNativeParallelIndexedWrites(ast:Chunk,mod:BytecodeModule):Chunk{
  const {bindings}=analyzeBindings(ast.body),refs=new Map<Expression,LexicalBinding|null>(),decls=new Map<Statement,LexicalBinding>();
  for(const bind of bindings){
    if(bind.declaration.kind==="local"&&bind.declaration.names.length===1)decls.set(bind.declaration,bind);
    for(const read of bind.reads)refs.set(read.node,refs.has(read.node)?null:bind);
  }
  const cache=new Map<number,ReturnType<typeof physical>>();
  function physical(id:number){
    const proto=mod.prototypes[id],raw=proto&&normalizationSource(proto);
    if(!proto||!raw?.lineInfo||!raw.locals.length||raw.instructions.length>20_000)return;
    const at=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    return {raw,at,orig:new Map(proto.instructions.map(op=>[op.pc,op.originalPc??op.pc])),
      targets:new Set(raw.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]))};
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements,index=new Map(rows.map((s,i)=>[s,i])),edits=new Map<object,object>(),removed=new Set<Statement>();
    for(let i=0;i+2<rows.length;i++){
      const calc=rows[i]!,store=rows[i+1]!,sink=rows[i+2]!;
      if(calc.kind!=="local"||calc.names.length!==1||calc.values.length!==1||calc.debugDeclaration||!calc.definition||calc.definition.debugName||
         store.kind!=="assign"||store.targets.length!==1||store.values.length!==1||!store.nativeTableStore||
         sink.kind!=="local"||sink.names.length!==1||sink.values.length!==1||!sink.definition?.debugName)continue;
      const rhs=calc.values[0]!,pos=store.targets[0]!,written=store.values[0]!;
      if(rhs.kind!=="binary"||rhs.left.kind!=="identifier"||rhs.right.kind!=="literal"||written.kind!=="literal"||
         pos.kind!=="index"||pos.table.kind!=="identifier"||pos.key.kind!=="identifier"||sink.values[0]?.kind!=="identifier")continue;
      const old=refs.get(rhs.left),next=decls.get(sink),tmp=decls.get(calc),table=refs.get(pos.table);
      const prior=old?.declaration,receiver=table?.declaration;
      if(!old||!next||!tmp||!table||new Set([old,next,tmp,table]).size!==4||
         [old,next,tmp,table].some(x=>x.scope!==b||x.captured||x.writes.length)||
         prior?.kind!=="local"||receiver?.kind!=="local"||receiver.values.length!==1||
         old.name!==sink.definition.debugName||!prior.definition||
         !next.reads.length||next.reads.some(r=>r.scope!==b||r.declarationRoot||(index.get(r.statement)??-1)<=i+2||refs.get(r.node)!==next)||
         old.reads.some(r=>r.node!==rhs.left&&r.node!==pos.key&&(index.get(r.statement)??Infinity)>=i)||
         refs.get(pos.key)!==old||refs.get(sink.values[0])!==tmp||tmp.reads.length!==1||
         bindings.filter(x=>x.scope===b&&x.name===old.name).length!==1)continue;
      const id=calc.definition.prototypeId;
      if(id!==store.nativeTableStore.prototypeId||id!==sink.definition.prototypeId||id!==prior.definition.prototypeId)continue;
      if(!cache.has(id))cache.set(id,physical(id));
      const d=cache.get(id);if(!d)continue;
      const calcPc=d.orig.get(calc.definition.pc),finishPc=d.orig.get(sink.definition.pc),storePc=store.nativeTableStore.pc;
      const ci=calcPc===undefined?undefined:d.at.get(calcPc),di=d.at.get(storePc),fi=finishPc===undefined?undefined:d.at.get(finishPc);
      if(ci===undefined||di!==ci+2||fi!==di+1)continue;
      const ops=d.raw.instructions,arith=ops[ci]!,value=ops[ci+1]!,write=ops[di]!,finish=ops[fi]!;
      const reg=prior.definition.register,receiverValue=receiver.values[0]!;
      const tableReg=receiver.definition?.prototypeId===id?receiver.definition.register:
        receiverValue.kind==="table"&&receiverValue.allocationSite?.ownerProtoId===id?receiverValue.allocationSite.register:undefined;
      const line=lineAt(d.raw,arith.pc);
      if(!line||ops.slice(ci,fi+1).some(op=>d.targets.has(op.pc)||op.jumpTarget!==undefined||lineAt(d.raw,op.pc)!==line)||
         arith.a!==calc.definition.register||arith.a===reg||arith.b!==reg||arithmetic.get(arith.opcode)!==rhs.op||
         write.opcode!==Opcode.SETTABLE||tableReg===undefined||write.b!==tableReg||write.c!==reg||
         value.a!==write.a||write.a===reg||write.a===arith.a||!Object.is(written.value,literal(d.raw,value))||
         finish.opcode!==Opcode.MOVE||finish.b!==arith.a||finish.a!==reg||sink.definition.register!==reg)continue;
      if(fromRegister.has(arith.opcode)){
        const operand=ops[ci-1];
        if(!operand||operand.a!==arith.c||operand.a===reg||operand.a===tableReg||d.targets.has(operand.pc)||
           operand.jumpTarget!==undefined||lineAt(d.raw,operand.pc)!==line||!Object.is(rhs.right.value,literal(d.raw,operand)))continue;
      }else{
        const k=d.raw.constants[arith.constantIndex??-1];
        if(!k||!("value" in k)||!Object.is(k.value,rhs.right.value))continue;
      }
      const occupied=d.raw.locals.filter(l=>l.register===reg&&l.startPc<=arith.pc&&l.endPc>finish.pc);
      if(occupied.length!==1||occupied[0]!.name!==old.name)continue;
      edits.set(calc,{kind:"assign",targets:[ident(old.name),pos],values:[rhs,written]} satisfies Statement);
      for(const ref of next.reads)edits.set(ref.node,ident(old.name));
      removed.add(store);removed.add(sink);i+=2;
    }
    return removed.size?replaceReferences({...b,statements:rows.filter(s=>!removed.has(s))},edits):b;
  });
  return body===ast.body?ast:{...ast,body};
}
