import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression, FunctionDeclaration, Statement } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";

/** A literal metatable can assign native closure debug names directly to
 * each field. Do not print those native anonymous slots as renamed locals:
 * a callable metamethod can observe its name, and user code can inspect it. */
export function recoverNativeMetatableFields(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  if (!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.DUPTABLE) &&
    p.constants.some(c=>c.kind==="string" && c.value==="setmetatable"))) return ast;
  const {bindings,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("setmetatable"))return ast;
  const owner=new Map<Expression,LexicalBinding>();
  for(const b of bindings) for(const r of b.reads) owner.set(r.node,b);
  for(const table of bindings){
    const decl=table.declaration, body=table.scope.statements;
    if (decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||
        decl.definition?.debugName||decl.debugDeclaration||table.captured||table.writes.length||
        table.reads.length<2||table.reads.length>5)continue;
    const initial=decl.values[0];
    if(initial?.kind!=="table"||!initial.nativeTableSite||initial.fields.length)continue;
    const site=initial.nativeTableSite, p=raw.prototypes[site.ownerProtoId], n=normalized.prototypes[site.ownerProtoId];
    if(!p||!n)continue;
    const toRaw=(pc:number)=>{const i=n.instructions.find(x=>x.pc===pc);return i?.originalPc??i?.pc;};
    const lookup=(pc:number|undefined)=>p.instructions.findIndex(i=>i.pc===pc);
    const start=lookup(toRaw(site.pc));
    const tableOp=p.instructions[start], keys=tableOp&&p.constants[tableOp.d];
    if(tableOp?.opcode!==Opcode.DUPTABLE||tableOp.a!==site.register||keys?.kind!=="table")continue;
    const desired=keys.keys.map(i=>p.constants[i]);
    if(desired.length!==table.reads.length-1||!desired.every(c=>c?.kind==="string"&&/^__[A-Za-z]+$/.test(c.value)))continue;
    const some=table.reads.at(-1)!, callStmt=some.statement;
    if(some.scope!==table.scope)continue;
    let result:Expression|undefined;
    if(callStmt.kind==="expression-stmt")result=callStmt.expression;
    else if(callStmt.kind==="return"&&callStmt.values.length===1)result=callStmt.values[0];
    const scalar=result?.kind==="paren";
    const call=result?.kind==="paren"?result.expression:result;
    if(call?.kind!=="call"||call.open||call.preserveBoundary||call.evaluation?.ownerProtoId!==p.id||
      call.args.length!==2||call.args[1]!==some.node||call.callee.kind!=="identifier")continue;
    const foundCallee=owner.get(call.callee), seed=foundCallee?.declaration;
    if(!foundCallee||foundCallee.scope!==table.scope||foundCallee.captured||foundCallee.writes.length||
      foundCallee.reads.length!==1||seed?.kind!=="local"||seed.names.length!==1||seed.values.length!==1||
      seed.values[0]?.kind!=="identifier"||seed.values[0].name!=="setmetatable"||owner.has(seed.values[0])||
      seed.definition?.prototypeId!==p.id||seed.definition.debugName||seed.debugDeclaration)continue;
    const firstArg=call.args[0];
    const target=firstArg&&owner.get(firstArg);
    if(firstArg?.kind!=="identifier"||!target||target.captured&&target.writes.length)continue;
    const end=lookup(toRaw(call.evaluation.pc)), nativeCall=p.instructions[end];
    const loadIndex=lookup(seed.definition.pc);
    const load=p.instructions[loadIndex], object=p.instructions[loadIndex+1];
    const name=load&&p.constants[load.constantIndex??load.aux??-1];
    const resultCount=callStmt.kind==="expression-stmt"?1:scalar?2:0;
    const tail=p.instructions[end+1];
    if((nativeCall?.opcode!==Opcode.CALL&&nativeCall?.opcode!==Opcode.CALLFB)||nativeCall.b!==3||nativeCall.c!==resultCount||
      callStmt.kind==="return"&&(tail?.opcode!==Opcode.RETURN||tail.a!==nativeCall.a||tail.b!==(scalar?2:0))||
      nativeCall.a+2!==tableOp.a||load?.opcode!==Opcode.GETGLOBAL||load.a!==nativeCall.a||
      name?.kind!=="string"||name.value!=="setmetatable"||loadIndex+2!==start||
      object?.opcode!==Opcode.MOVE||object.a!==nativeCall.a+1||
      p.locals.some(l=>l.register===tableOp.a&&l.startPc<=nativeCall.pc&&l.endPc>tableOp.pc))continue;
    const statements=new Set<Statement>([decl]);
    const fields:Array<{name:string;value:Extract<Expression,{kind:"function-expr"}>}>=[];
    let cursor=start+1;
    for(const r of table.reads.slice(0,-1)){
      const assign=r.statement;
      if(r.scope!==table.scope||assign.kind!=="assign"||assign.targets.length!==1||assign.values.length!==1)break;
      const field=assign.targets[0]!, value=assign.values[0]!;
      if(field.kind!=="index"||field.table!==r.node||field.key.kind!=="literal"||typeof field.key.value!=="string")break;
      const fnBinding=owner.get(value), fn=fnBinding?.declaration;
      if(!fnBinding||fnBinding.scope!==table.scope||fnBinding.captured||fnBinding.writes.length||fnBinding.reads.length!==1||
        fn?.kind!=="function-decl"||!fn.local||fn.creationSite?.ownerProtoId!==p.id||fn.closureIdentity)break;
      const [keyOp,closure]=p.instructions.slice(cursor,cursor+2);
      const label=keyOp&&p.constants[keyOp.constantIndex??keyOp.d];
      const child=closure?.opcode===Opcode.NEWCLOSURE?raw.prototypes[p.childProtoIds[closure.d]??-1]:undefined;
      if(!closure||!child||child.numUpvalues>32||!keyOp||
        (keyOp.opcode!==Opcode.LOADK&&keyOp.opcode!==Opcode.LOADKX)||label?.kind!=="string"||label.value!==field.key.value||
        closure.pc!==toRaw(fn.creationSite.pc)||child.debugName!==label.value)break;
      const stop=cursor+2+child.numUpvalues,write=p.instructions[stop];
      if(write?.opcode!==Opcode.SETTABLE||write.a!==closure.a||write.b!==tableOp.a||write.c!==keyOp.a||
        p.instructions.slice(cursor+2,stop).some(i=>i.opcode!==Opcode.CAPTURE||i.a>2||i.a!==2&&i.b>=nativeCall.a)||
        p.locals.some(l=>l.register===closure.a&&l.startPc<write.pc+write.width&&l.endPc>closure.pc))break;
      if(fields.some(f=>f.name===label.value))break;
      const {kind:_,local:__,name:___,...detail}=fn as FunctionDeclaration;
      fields.push({name:label.value,value:{...detail,kind:"function-expr",debugName:label.value}});
      statements.add(fn);
      statements.add(assign);
      cursor=stop+1;
    }
    if(fields.length!==desired.length||cursor!==end||
      !desired.every((key,j)=>key?.kind==="string"&&fields[j]?.name===key.value)||
      p.instructions.some(i=>(i.pc<tableOp.pc||i.pc>nativeCall.pc)&&
        i.jumpTarget!==undefined&&i.jumpTarget>tableOp.pc&&i.jumpTarget<=nativeCall.pc))continue;
    const at=body.indexOf(callStmt), first=at-statements.size;
    if(first<1||body[first-1]!==seed||!body.slice(first,at).every(s=>statements.has(s)))continue;
    const joined:Expression={...call,args:[call.args[0]!,{...initial,fields}]};
    if(callStmt.kind==="expression-stmt")body.splice(first,statements.size+1,{...callStmt,expression:joined});
    else if(callStmt.kind==="return")body.splice(first,statements.size+1,{...callStmt,
      values:[scalar?{kind:"paren",expression:joined}:joined]});
  }
  return ast;
}
