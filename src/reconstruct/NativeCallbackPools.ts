import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type FunctionExpression,type Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Local=Extract<Statement,{kind:"local"}>;
type Method=Extract<Expression,{kind:"method-call"}>;
const literalClosure=(s:Statement):FunctionExpression|undefined=>
  s.kind==="local"&&s.names.length===1&&s.values.length===1&&s.values[0]?.kind==="function-expr"?s.values[0]:undefined;
const str=(p:Prototype,i:number|undefined)=>{
  const k=p.constants[i??-1];
  return k?.kind==="string"?k.value:undefined;
};
const pool=(p:Prototype,k:number)=>{
  const c=p.constants[k];return c?.kind==="closure"?c.protoId:undefined;
};
const unparen=(e:Expression):Expression=>e.kind==="paren"?unparen(e.expression):e;

/** Re-outline an originally inlined single-call wrapper only when its
 * retained prototype and *every* shared callback load prove the same
 * native pool. The optimizer, not a source-level cache, still performs
 * the closure loads in the current environment of the original owner. */
export function recoverNativeCallbackPools(ast:Chunk,mod:BytecodeModule):{
  ast:Chunk; keys:ReadonlySet<string>; requiresOptimization2:boolean;
}{
  const keys=new Set<string>();
  const unchanged={ast,keys,requiresOptimization2:false};
  const {bindings,globals}=analyzeBindings(ast.body);
  if(globals.has("getfenv")||globals.has("setfenv")||rewriteRegisterCount(bindings.filter(b=>b.depth===0),ast.body)>106)return unchanged;
  const normalized=mod.prototypes[mod.mainProtoId];
  if(!normalized)return unchanged;
  const main=normalizationSource(normalized);
  if(!main.lineInfo||main.feedback.length||main.maxStackSize>106)return unchanged;
  const mapped=new Map(normalized.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const indices=new Map(main.instructions.map((op,i)=>[op.pc,i]));
  const jumps=new Set(main.instructions.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
  const byDeclaration=new Map<Statement,LexicalBinding>();
  for(const b of bindings)if(b.scope===ast.body&&b.declaration.kind==="local"&&b.declaration.names.length===1)
    byDeclaration.set(b.declaration,b);
  const byCallback=new Map<object,Method|null>();
  const pending:unknown[]=[ast.body];
  let budget=100000;
  while(pending.length){
    if(--budget===0)return unchanged;
    const value=pending.pop();
    if(!value||typeof value!=="object")continue;
    const e=value as Expression;
    if(e.kind==="method-call"&&e.args.length===2&&e.args[1]!.kind==="identifier"){
      const key=e.args[1]!;
      byCallback.set(key,byCallback.has(key)?null:e);
    }
    pending.push(...Object.values(value));
  }
  const indexOf=new Map(ast.body.statements.map((statement,i)=>[statement,i]));
  const claimed=new Set<Local>();
  const changes=new Map<object,object>();
  for(const [decl,n] of indexOf){
    const wrapper=literalClosure(decl),id=wrapper?.closureIdentity,b=byDeclaration.get(decl);
    if(!wrapper||!id||!b||b.writes.length||b.captured||!wrapper.debugName||
       wrapper.debugName!==b.name||id.ownerProtoId!==main.id||id.captureCount!==0||
       wrapper.params.length!==1||wrapper.isVararg||globals.has(b.name))continue;
    const child=mod.prototypes[id.childProtoId];
    if(!child)continue;
    const raw=normalizationSource(child),[key,cb,lookup,call,ret]=raw.instructions;
    if(!raw.lineInfo||raw.numParams!==1||raw.numUpvalues||raw.isVararg||raw.feedback.length||raw.maxStackSize>8||
       raw.instructions.length!==5||key?.opcode!==Opcode.LOADK||cb?.opcode!==Opcode.DUPCLOSURE||
       lookup?.opcode!==Opcode.NAMECALL||call?.opcode!==Opcode.CALL||ret?.opcode!==Opcode.RETURN||
       lookup.b!==0||key.a!==lookup.a+2||cb.a!==lookup.a+3||call.a!==lookup.a||call.b!==4||call.c!==2||
       ret.a!==call.a||ret.b!==2||raw.childProtoIds.length!==1)continue;
    const constant=str(raw,key.constantIndex),name=str(raw,lookup.constantIndex),callbackId=pool(raw,cb.d);
    const callback=callbackId===undefined?undefined:mod.prototypes[callbackId],line=lineAt(raw,lookup.pc);
    if(constant===undefined||name===undefined||callbackId===undefined||!callback||callback.numUpvalues||callback.debugName||
       raw.childProtoIds[0]!==callbackId||line===undefined)continue;
    const [callbackDecl,returned]=wrapper.body.statements;
    if(wrapper.body.statements.length!==2||!callbackDecl||returned?.kind!=="return"||returned.values.length!==1)continue;
    const own=literalClosure(callbackDecl);
    const ownReturn=unparen(returned.values[0]!);
    if(!own?.closureIdentity||own.closureIdentity.childProtoId!==callbackId||ownReturn.kind!=="method-call"||
       ownReturn.open||ownReturn.name!==name||ownReturn.object.kind!=="identifier"||ownReturn.object.name!==wrapper.params[0]||
       ownReturn.args.length!==2||ownReturn.args[0]?.kind!=="literal"||ownReturn.args[0].value!==constant||
       ownReturn.args[1]?.kind!=="identifier"||callbackDecl.kind!=="local"||ownReturn.args[1].name!==callbackDecl.names[0])continue;
    const ks=main.constants.flatMap((_,k)=>pool(main,k)===callbackId?[k]:[]);
    if(ks.length!==1)continue;
    const k=ks[0]!,slot=main.instructions.filter(op=>op.opcode===Opcode.DUPCLOSURE&&op.d===k);
    if(slot.length<2||slot.length>64)continue;
    const plan:Array<{statement:Local,method:Method}>=[];
    const witnessed=new Set<number>();
    for(const [statement,i] of indexOf){
      const fn=literalClosure(statement),w=fn?.closureIdentity;
      if(w?.ownerProtoId!==main.id||w.constantIndex!==k||w.childProtoId!==callbackId||w.captureCount!==0)continue;
      const ref=byDeclaration.get(statement);
      if(statement.kind!=="local"||claimed.has(statement)||i<=n||!ref||ref.captured||ref.writes.length||ref.reads.length!==1||
         ref.reads[0]!.scope!==ast.body||indexOf.get(ref.reads[0]!.statement)!==i+1)break;
      const method=byCallback.get(ref.reads[0]!.node),loc=indices.get(mapped.get(w.pc)??-1);
      if(!method||method.open||method.name!==name||method.args[0]?.kind!=="literal"||method.args[0].value!==constant||
         !method.evaluation||method.evaluation.ownerProtoId!==main.id||
         method.object.kind!=="identifier"&&method.object.kind!=="literal"||loc===undefined||loc<1)break;
      const build=main.instructions[loc]!,before=main.instructions[loc-1]!,invoke=main.instructions[loc+1],consume=main.instructions[loc+2];
      if(witnessed.has(build.pc)||build.opcode!==Opcode.DUPCLOSURE||build.d!==k||
         before.opcode!==Opcode.LOADK||str(main,before.constantIndex)!==constant||
         invoke?.opcode!==Opcode.NAMECALL||str(main,invoke.constantIndex)!==name||consume?.opcode!==Opcode.CALL||
         consume.a!==invoke.a||consume.b!==4||consume.c!==2||build.a!==invoke.a+3||before.a!==invoke.a+2||
         mapped.get(method.evaluation.pc)!==consume.pc||[before,build,invoke,consume].some(op=>lineAt(main,op.pc)!==line||jumps.has(op.pc)))
        break;
      witnessed.add(build.pc);
      plan.push({statement,method});
    }
    if(plan.length!==slot.length||slot.some(op=>!witnessed.has(op.pc)))continue;
    keys.add(`${main.id}:${k}`);
    for(const {statement,method} of plan){
      claimed.add(statement);
      changes.set(method,{kind:"call",callee:ident(b.name),args:[method.object],open:false,
        evaluation:method.evaluation,nativeScalarWrapper:true} satisfies Expression);
    }
  }
  if(!keys.size)return unchanged;
  return {ast:replaceReferences({...ast,body:{...ast.body,statements:ast.body.statements.filter(s=>!claimed.has(s as Local))}},changes),
    keys,requiresOptimization2:true};
}
