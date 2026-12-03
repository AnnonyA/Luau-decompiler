import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {mapStatementExpressions,rewriteExpression} from "../ast/AstWalk.js";
import type {CallExpression,Chunk,Expression,FunctionExpression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Reassemble a native private closure record immediately consumed by a call.
 * The raw callee must have been snapshotted before the exact allocation and its
 * entire field initialization, and may not be an effectful lookup. */
export function recoverNativeClosureCallRecords(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of b.reads){
    const old=owners.get(node);owners.set(node,old===undefined||old===b?b:null);
  }
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      decl.definition?.debugName||decl.slotDefinitions||decl.types?.some(Boolean)||b.captured||b.writes.length||
      b.reads.length<2||b.reads.length>12)continue;
    const value=decl.values[0],site=value?.kind==="table"?value.nativeTableSite:undefined;
    if(!site||value?.kind!=="table")continue;
    const body=b.scope.statements,begin=body.indexOf(decl);
    if(begin<0)continue;
    const n=normal.prototypes[site.ownerProtoId],p=raw.prototypes[site.ownerProtoId];
    if(!n||!p?.lineInfo)continue;
    const ins=p.instructions;
    const origin=(pc:number)=>{const i=n.instructions.find(x=>x.pc===pc);return i?.originalPc??i?.pc;};
    const i=ins.findIndex(x=>x.pc===site.pc),alloc=ins[i],callee=ins[i-1];
    if(alloc?.opcode!==Opcode.DUPTABLE||alloc.a!==site.register||!callee||
      callee.a!==alloc.a-1||!(callee.opcode===Opcode.GETUPVAL||callee.opcode===Opcode.MOVE&&callee.b<callee.a))continue;
    const template=p.constants[alloc.d];
    const entries=template?.kind==="tableWithConstants"?template.entries:
      template?.kind==="table"?template.keys.map(key=>({key,value:-1})):undefined;
    if(!entries||entries.length<2||entries.length>12||entries.some(e=>e.value!==-1)||
      new Set(entries.map(e=>e.key)).size!==entries.length||value.fields.length+b.reads.length!==entries.length+1)continue;
    const own=b.reads.at(-1)!,consume=body[begin+b.reads.length];
    if(!consume||own.statement!==consume||own.scope!==b.scope||owners.get(own.node)!==b)continue;
    if(consume.kind!=="local"&&consume.kind!=="return"&&consume.kind!=="expression-stmt")continue;
    if(consume.kind!=="expression-stmt"&&consume.values.length!==1)continue;
    let head=consume.kind==="expression-stmt"?consume.expression:consume.values[0];
    let invoke:CallExpression|undefined;
    while(head){
      if(head.kind==="paren"){head=head.expression;continue;}
      if(head.kind!=="call")break;
      if(head.args[0]===own.node){invoke=head;break;}
      head=head.callee;
    }
    if(!invoke||invoke.open||invoke.args.length!==1||invoke.callee.kind!=="identifier"||!owners.get(invoke.callee)||
      invoke.evaluation?.ownerProtoId!==p.id||invoke.evaluation.operandPcs[0]===undefined||
      invoke.evaluation.operandPcs[1]===undefined||origin(invoke.evaluation.operandPcs[0])!==callee.pc||
      origin(invoke.evaluation.operandPcs[1])!==alloc.pc)continue;
    let at=i+1;
    const fields:TableField[]=[];
    for(const [fieldIndex,entry] of entries.entries()){
      const name=p.constants[entry.key],op=ins[at];
      if(name?.kind!=="string"||!isValidIdentifier(name.value)||!op||
        (op.opcode!==Opcode.NEWCLOSURE&&op.opcode!==Opcode.DUPCLOSURE)||op.a!==alloc.a+1)break;
      const pool=op.opcode===Opcode.DUPCLOSURE?p.constants[op.d]:undefined;
      const childId=op.opcode===Opcode.NEWCLOSURE?p.childProtoIds[op.d]:pool?.kind==="closure"?pool.protoId:undefined;
      const child=raw.prototypes[childId??-1];
      if(!child||child.debugName!==name.value||child.numUpvalues>24||
        op.opcode===Opcode.DUPCLOSURE&&child.numUpvalues!==0)break;
      const end=at+1+child.numUpvalues,store=ins[end];
      if(store?.opcode!==Opcode.SETTABLEKS||store.a!==op.a||store.b!==alloc.a||store.constantIndex!==entry.key||
        lineAt(p,op.pc)!==lineAt(p,store.pc)||
        ins.slice(at+1,end).some(x=>x.opcode!==Opcode.CAPTURE||x.a>2||x.a!==2&&x.b>=alloc.a))break;
      const represented=value.fields[fieldIndex];
      let fieldValue:FunctionExpression;
      if(represented){
        if(represented.name!==name.value||represented.key||represented.list||represented.value.kind!=="function-expr")break;
        fieldValue=represented.value;
      }else{
        const suffix=fieldIndex-value.fields.length;
        const member=body[begin+1+suffix],read=b.reads[suffix];
        if(member?.kind!=="function-decl"||member.local||member.name!==b.name+"."+name.value||
          read?.statement!==member||!read.declarationRoot||read.scope!==b.scope)break;
        const {kind:_,local:__,name:___,...rest}=member;
        fieldValue={...rest,kind:"function-expr",debugName:name.value};
      }
      if(fieldValue.debugName!==child.debugName||fieldValue.isVararg!==child.isVararg||
        fieldValue.params.length!==child.numParams||fieldValue.creationSite?.ownerProtoId!==p.id||
        origin(fieldValue.creationSite.pc)!==op.pc)break;
      const identity=fieldValue.closureIdentity;
      if(op.opcode===Opcode.DUPCLOSURE?
        (!identity||identity.ownerProtoId!==p.id||identity.constantIndex!==op.d||identity.childProtoId!==childId||identity.captureCount!==0):
        identity!==undefined)break;
      fields.push({name:name.value,value:fieldValue});
      at=end+1;
    }
    const call=ins[at];
    if(fields.length!==entries.length||!call||(call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||
      call.a!==callee.a||call.b!==2||call.c!==2||origin(invoke.evaluation.pc)!==call.pc||
      ins.some(x=>x.jumpTarget!==undefined&&x.jumpTarget>callee.pc&&x.jumpTarget<=call.pc)||
      p.locals.some(l=>l.register===alloc.a&&l.startPc<=call.pc&&l.endPc>alloc.pc))continue;
    const result=mapStatementExpressions(consume,e=>rewriteExpression(e,
      node=>node===invoke?{...invoke,args:[{...value,fields}]}:node));
    if(result===consume)continue;
    body.splice(begin,b.reads.length+1,result);
  }
  return ast;
}
