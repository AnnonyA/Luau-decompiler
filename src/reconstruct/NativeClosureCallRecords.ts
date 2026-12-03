import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {mapStatementExpressions,rewriteExpression} from "../ast/AstWalk.js";
import type {CallExpression,Chunk,Expression,FunctionExpression,Statement,TableField} from "../ast/Ast.js";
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
    const own=b.reads.at(-1)!,consume=own.statement,stop=body.indexOf(consume);
    if(stop<=begin||stop-begin>36||own.scope!==b.scope||owners.get(own.node)!==b)continue;
    const replaced=new Set<Statement>([decl]);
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
      const name=p.constants[entry.key],keyIns=ins[at];
      const keyed=(keyIns?.opcode===Opcode.LOADK||keyIns?.opcode===Opcode.LOADKX)&&
        keyIns.a===alloc.a+1&&keyIns.constantIndex===entry.key;
      const op=ins[at+Number(keyed)];
      if(name?.kind!=="string"||!isValidIdentifier(name.value)||!op||
        (op.opcode!==Opcode.NEWCLOSURE&&op.opcode!==Opcode.DUPCLOSURE)||op.a!==alloc.a+1+Number(keyed))break;
      const pool=op.opcode===Opcode.DUPCLOSURE?p.constants[op.d]:undefined;
      const childId=op.opcode===Opcode.NEWCLOSURE?p.childProtoIds[op.d]:pool?.kind==="closure"?pool.protoId:undefined;
      const child=raw.prototypes[childId??-1];
      if(!child||child.debugName!==name.value||child.numUpvalues>24||
        op.opcode===Opcode.DUPCLOSURE&&child.numUpvalues!==0)break;
      const end=at+Number(keyed)+1+child.numUpvalues,store=ins[end];
      if(!store||store.a!==op.a||store.b!==alloc.a||
        (keyed?(store.opcode!==Opcode.SETTABLE||store.c!==keyIns.a||lineAt(p,keyIns.pc)!==lineAt(p,op.pc)):
          (store.opcode!==Opcode.SETTABLEKS||store.constantIndex!==entry.key))||
        lineAt(p,op.pc)!==lineAt(p,store.pc)||
        ins.slice(at+Number(keyed)+1,end).some(x=>x.opcode!==Opcode.CAPTURE||x.a>2||x.a!==2&&x.b>=alloc.a)||
        keyed&&p.locals.some(l=>l.register===op.a&&l.startPc<=store.pc&&l.endPc>op.pc))break;
      const represented=value.fields[fieldIndex];
      let fieldValue:FunctionExpression;
      if(represented){
        if(represented.name!==name.value||represented.key||represented.list||represented.value.kind!=="function-expr")break;
        fieldValue=represented.value;
      }else{
        const suffix=fieldIndex-value.fields.length;
        const read=b.reads[suffix],member=read?.statement;
        if(!member||read.scope!==b.scope||!body.slice(begin+1,stop).includes(member))break;
        if(member.kind==="function-decl"&&!member.local&&read.declarationRoot&&member.name===b.name+"."+name.value){
          const {kind:_,local:__,name:___,...rest}=member;
          fieldValue={...rest,kind:"function-expr",debugName:name.value};
        }else{
          // O0 stages the literal key in a register, then assigns a separately
          // printed closure to the private record. Only consume the synthetic
          // function binding when no other reference sees that binding.
          if(!keyed||member.kind!=="assign"||member.targets.length!==1||member.values.length!==1)break;
          const target=member.targets[0],source=member.values[0];
          if(target?.kind!=="index"||read.node!==target.table||target.key.kind!=="literal"||
            target.key.value!==name.value||source?.kind!=="identifier")break;
          const alias=owners.get(source),d=alias?.declaration;
          if(!alias||!d||alias===b||alias.scope!==b.scope||alias.captured||alias.reads.length!==1)break;
          const start=body.indexOf(d as Statement),storeIndex=body.indexOf(member);
          if(start<Math.max(0,begin-2)||start>=storeIndex||storeIndex>=stop)break;
          if(d.kind==="function-decl"&&d.local&&alias.writes.length===0&&d.name===name.value){
            const {kind:_,local:__,name:___,...rest}=d;
            fieldValue={...rest,kind:"function-expr",debugName:name.value};
          }else{
            if(d.kind!=="local"||d.names.length!==1||d.values.length!==0||d.debugDeclaration||
              d.definition?.debugName||d.slotDefinitions||d.types?.some(Boolean)||alias.writes.length!==1)break;
            const write=alias.writes[0]!,set=write.statement;
            if(write.scope!==b.scope||body[start+1]!==set||start+1>=storeIndex||
              set.kind!=="assign"||set.targets.length!==1||set.targets[0]!==write.node||set.values.length!==1||
              set.values[0]?.kind!=="function-expr")break;
            fieldValue=set.values[0];replaced.add(set);
          }
          replaced.add(d);
        }
        replaced.add(member);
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
    let first=begin;
    while(first>0&&replaced.has(body[first-1]!))first--;
    if(replaced.size!==stop-first||body.slice(first,stop).some(s=>!replaced.has(s)))continue;
    const result=mapStatementExpressions(consume,e=>rewriteExpression(e,
      node=>node===invoke?{...invoke,args:[{...value,fields}]}:node));
    if(result===consume)continue;
    body.splice(first,stop-first+1,result);
  }
  return ast;
}
