import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {BuiltinFunction,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

const publicLabel=/^invalid first arg(?:ument)? to ([A-Za-z_][A-Za-z0-9_]{0,47})$/;
const bare=(v:Expression):Expression=>{while(v.kind==="paren")v=v.expression;return v;};

/** Recover an existing anonymous callback binding only if its native
 * first-formal diagnostic agrees with two distinct wrapped exports of
 * that exact closure. A field name alone is never a local-name witness. */
export function recoverDocumentedClosureOwnership(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(raw.prototypes.some(p=>p.locals.length||p.upvalueNames.length)||!raw.strings.some(s=>publicLabel.test(s)))return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.bindings.length>2500||baseline.globalWrites.has("assert")||baseline.globalWrites.has("type"))return ast;
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of baseline.bindings)for(const r of [...b.reads,...b.writes]){
    const prior=owners.get(r.node);owners.set(r.node,prior===undefined||prior===b?b:null);
  }
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const equivalent=()=>{
    const after=analyzeBindings(ast.body);
    return after.globals.size===baseline.globals.size&&[...baseline.globals].every(x=>after.globals.has(x))&&
      after.globalWrites.size===baseline.globalWrites.size&&[...baseline.globalWrites].every(x=>after.globalWrites.has(x))&&
      after.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=after.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&a.captured===b.captured&&
          a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,j)=>key(r)===key(b.reads[j]!))&&a.writes.every((r,j)=>key(r)===key(b.writes[j]!));
      });
  };
  let attempts=16;
  for(const b of baseline.bindings){
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||b.declarationIndex!==0||b.writes.length||
      b.reads.length<2||b.reads.length>16||!/^(?:callback\d*|function_?\d+)$/.test(b.name)||
      b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const f=d.values[0]!;
    if(f.kind!=="function-expr"||f.debugName||f.isVararg||!f.params.length||!f.creationSite)continue;
    const site=f.creationSite,src=raw.prototypes[site.ownerProtoId],np=normal.prototypes[site.ownerProtoId];
    const native=np?.instructions.find(x=>x.pc===site.pc);
    const create=src?.instructions.find(x=>x.pc===(native?.originalPc??native?.pc));
    const duplicate=create?.opcode===Opcode.DUPCLOSURE?src?.constants[create.d]:undefined;
    const child=create?.opcode===Opcode.NEWCLOSURE?src?.childProtoIds[create.d]:duplicate?.kind==="closure"?duplicate.protoId:undefined;
    const p=child===undefined?undefined:raw.prototypes[child];
    const identity=f.closureIdentity;
    if(!p||p.debugName||p.numParams!==f.params.length||identity&&
      (create?.opcode!==Opcode.DUPCLOSURE||identity.childProtoId!==p.id||identity.ownerProtoId!==site.ownerProtoId||
       identity.pc!==site.pc||identity.constantIndex!==create.d||identity.captureCount!==p.numUpvalues))continue;
    const param=baseline.bindings.find(x=>x.declaration===f&&x.scope===f.body&&x.declarationIndex===0);
    if(!param)continue;
    const witnesses=new Set<string>();
    for(const [atStatement,stmt] of f.body.statements.slice(0,8).entries()){
      const call=stmt.kind==="expression-stmt"?bare(stmt.expression):undefined;
      if(call?.kind!=="call"||call.open||call.args.length!==2||call.callee.kind!=="identifier"||
        call.callee.name!=="assert"||owners.has(call.callee)||call.evaluation?.ownerProtoId!==p.id)continue;
      const msg=bare(call.args[1]!);
      if(msg.kind!=="literal"||typeof msg.value!=="string")continue;
      const label=publicLabel.exec(msg.value)?.[1];
      if(!label||!isValidIdentifier(label)||baseline.globals.has(label))continue;
      let guard=bare(call.args[0]!);
      const prior=f.body.statements[atStatement-1];
      if(guard.kind==="identifier"&&prior?.kind==="local"&&prior.preserveEvaluationOrder&&
        prior.names.length===1&&prior.values.length===1&&prior.definition?.prototypeId===p.id){
        const origin=owners.get(guard);
        if(origin?.declaration===prior&&!origin.writes.length&&origin.reads.length===1&&!origin.captured)
          guard=bare(prior.values[0]!);
      }
      if(guard.kind!=="binary"||![">",">=","<","<=","==","~="].includes(guard.op))continue;
      const pair=[bare(guard.left),bare(guard.right)],constant=pair.find(x=>x.kind==="literal");
      let value=pair.find(x=>x!==constant);
      if(value?.kind==="call"&&!value.open&&value.callee.kind==="identifier"&&value.callee.name==="type"&&
        !owners.has(value.callee)&&value.args.length===1&&constant?.value==="function")value=bare(value.args[0]!);
      if(!value||owners.get(value)!==param||!constant)continue;
      const o=normal.prototypes[p.id]?.instructions.find(x=>x.pc===call.evaluation!.pc);
      const at=p.instructions.findIndex(x=>x.pc===(o?.originalPc??o?.pc));
      const nativeCall=p.instructions[at],load=p.instructions[at-2],callee=p.instructions[at-1];
      const fast=p.instructions[at-3],constantText=fast&&p.constants[fast.constantIndex??-1],
        imported=callee&&p.constants[callee.constantIndex??-1];
      if(nativeCall?.opcode!==Opcode.CALL||nativeCall.b!==3||nativeCall.c!==1||
        fast?.opcode!==Opcode.FASTCALL2K||fast.builtinId!==BuiltinFunction.ASSERT||fast.jumpTarget!==nativeCall.pc+nativeCall.width||
        fast.b!==nativeCall.a+1||constantText?.kind!=="string"||constantText.value!==msg.value||
        callee?.opcode!==Opcode.GETIMPORT||callee.a!==nativeCall.a||imported?.kind!=="import"||
        imported.path.length!==1||imported.path[0]!=="assert"||load?.opcode!==Opcode.LOADK||
        load.a!==nativeCall.a+2||load.constantIndex!==fast.constantIndex)continue;
      witnesses.add(label);
    }
    if(witnesses.size!==1)continue;
    const name=witnesses.values().next().value!;
    const exports:Array<{stmt:Statement,table:LexicalBinding,wrapper:LexicalBinding}>=[];
    for(const r of b.reads){
      const s=r.statement;
      if(r.scope!==b.scope||s.kind!=="assign"||s.targets.length!==1||s.values.length!==1)continue;
      const target=s.targets[0]!,v=bare(s.values[0]!);
      const label=target.kind==="property"?target.name:target.kind==="index"&&target.key.kind==="literal"?target.key.value:undefined;
      if(typeof label!=="string"||target.kind!=="property"&&target.kind!=="index"||
        v.kind!=="call"||v.open||v.args.length!==1||bare(v.args[0]!)!==r.node||v.evaluation?.ownerProtoId!==site.ownerProtoId||
        v.evaluation.operandPcs[1]!==site.pc)continue;
      const table=owners.get(target.kind==="index"?target.table:target.object),wrapper=owners.get(bare(v.callee));
      if(!table||!wrapper||table.scope!==b.scope||wrapper.scope!==b.scope||wrapper.writes.length)continue;
      if(label!==name){exports.length=0;break;}
      exports.push({stmt:s,table,wrapper});
    }
    if(exports.length!==2||exports[0]!.table===exports[1]!.table||exports[0]!.wrapper===exports[1]!.wrapper||
      b.scope.statements.indexOf(exports[0]!.stmt)+1!==b.scope.statements.indexOf(exports[1]!.stmt))continue;
    if(attempts--<=0)break;
    const rename=(v:string)=>{d.names[0]=v;for(const r of b.reads)r.node.name=v;};
    rename(name);
    if(!equivalent())rename(b.name);
  }
  return ast;
}
