import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {mapStatementExpressions,rewriteExpression} from "../ast/AstWalk.js";
import {BuiltinFunction,isFastCall,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

const unparen=(e:Expression)=>{while(e.kind==="paren")e=e.expression;return e;};
const callOp=(op:Opcode)=>op===Opcode.CALL||op===Opcode.CALLFB;

/** Rejoin an anonymous closure separated from the method argument slot
 * where the native compiler created it. Named callback locals, unknown
 * enclosing effects, and genuine native MOVE arguments stay separate. */
export function recoverNativeMethodClosureArgument(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(x=>x.opcode===Opcode.NEWCLOSURE)&&
      p.instructions.some(x=>x.opcode===Opcode.NAMECALL)))return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const binding of bindings)for(const {node} of binding.reads){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===binding?binding:null);
  }
  for(const b of bindings){
    const decl=b.declaration, use=b.reads[0];
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||decl.debugDeclaration||
      decl.definition?.debugName||decl.slotDefinitions||decl.types?.some(Boolean)||
      b.captured||b.writes.length||b.reads.length!==1||!use||owners.get(use.node)!==b||
      use.declarationRoot||use.scope!==b.scope)continue;
    const fn=decl.values[0],body=b.scope.statements,at=body.indexOf(decl),st=body[at+1];
    if(fn?.kind!=="function-expr"||!fn.creationSite||fn.closureIdentity||fn.debugName||at<0||st!==use.statement)continue;
    const list=st.kind==="expression-stmt"?[st.expression]:
      (st.kind==="local"&&st.names.length===1||st.kind==="assign"&&st.targets.length===1&&st.targets[0]?.kind==="identifier")?st.values:[];
    if(list.length!==1)continue;
    const root=unparen(list[0]!), outer=root.kind==="call"?root:undefined;
    const candidate=outer?outer.args.at(-1):root, inner=candidate&&unparen(candidate);
    if(inner?.kind!=="method-call"||inner.object.kind!=="identifier"||!owners.get(inner.object)||
      inner.args.length!==1||inner.args[0]!==use.node||inner.open||!inner.evaluation||
      inner.evaluation.ownerProtoId!==fn.creationSite.ownerProtoId)continue;
    const id=inner.evaluation.ownerProtoId,p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n)continue;
    const origin=(pc:number|undefined)=>{const i=pc===undefined?undefined:n.instructions.find(x=>x.pc===pc);return i?.originalPc??i?.pc;};
    const pos=p.instructions.findIndex(i=>i.pc===origin(fn.creationSite!.pc)), closure=p.instructions[pos];
    if(closure?.opcode!==Opcode.NEWCLOSURE||origin(inner.evaluation.operandPcs[1])!==closure.pc)continue;
    const child=raw.prototypes[p.childProtoIds[closure.d]??-1];
    if(!child||child.debugName||child.numUpvalues>32||child.numParams!==fn.params.length||child.isVararg!==fn.isVararg)continue;
    const packet=pos+1+child.numUpvalues, namecall=p.instructions[packet],invoke=p.instructions[packet+1];
    const key=p.constants[namecall?.constantIndex??-1],line=lineAt(p,closure.pc);
    if(namecall?.opcode!==Opcode.NAMECALL||key?.kind!=="string"||key.value!==inner.name||
      !invoke||!callOp(invoke.opcode)||invoke.pc!==origin(inner.evaluation.pc)||
      namecall.a!==invoke.a||closure.a!==invoke.a+2||invoke.b!==3||
      namecall.b===closure.a||invoke.pc!==namecall.pc+namecall.width||
      line===undefined||lineAt(p,namecall.pc)!==line||lineAt(p,invoke.pc)!==line||
      p.instructions.slice(pos+1,packet).some(i=>i.opcode!==Opcode.CAPTURE||i.a!==2&&i.b===closure.a)||
      p.locals.some(l=>l.register===closure.a&&l.startPc<=invoke.pc&&l.endPc>closure.pc)||
      p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>closure.pc&&i.jumpTarget<=invoke.pc))continue;
    if(outer){
      // In an open table.insert argument, the pinned VM calls the method
      // before resolving the fallback. No enclosing lookup can run early.
      const [fast,load,call]=p.instructions.slice(packet+2,packet+5);
      const importPath=load&&p.constants[load.d];
      if(!outer.open||outer.args.length!==2||outer.args[0]?.kind!=="identifier"||!owners.get(outer.args[0])||
        outer.callee.kind!=="property"||outer.callee.name!=="insert"||outer.callee.object.kind!=="identifier"||
        outer.callee.object.name!=="table"||owners.has(outer.callee.object)||
        outer.evaluation?.ownerProtoId!==id||!fast||!isFastCall(fast.opcode)||fast.a!==BuiltinFunction.TABLE_INSERT||
        load?.opcode!==Opcode.GETIMPORT||importPath?.kind!=="import"||importPath.path.join(".")!=="table.insert"||
        !call||!callOp(call.opcode)||call.b!==0||call.a!==load.a||
        call.pc!==origin(outer.evaluation.pc)||invoke.a!==call.a+2||fast.jumpTarget!==call.pc+call.width)continue;
    }
    const replaced:Statement=mapStatementExpressions(st,e=>rewriteExpression(e,x=>x===use.node?fn:x));
    if(replaced!==st)body.splice(at,2,replaced);
  }
  return ast;
}

/** A fixed table.insert packet can split its fresh second argument across
 * the fast path and import fallback. Rejoin the same native argument only
 * while its captures are private immutable lexical bindings. */
export function recoverNativeInsertClosureArgument(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.FASTCALL2&&i.a===BuiltinFunction.TABLE_INSERT)&&
      p.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE)))return ast;
  const {bindings,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("table"))return ast;
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const old=owners.get(r.node);owners.set(r.node,old===undefined||old===b?b:null);
  }
  for(const b of bindings){
    const d=b.declaration,r=b.reads[0];
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||d.debugDeclaration||
      d.definition?.debugName||d.slotDefinitions||d.types?.some(Boolean)||b.captured||
      b.writes.length||b.reads.length!==1||!r||r.declarationRoot||r.scope!==b.scope)continue;
    const fn=d.values[0],body=b.scope.statements,at=body.indexOf(d),st=body[at+1];
    if(fn?.kind!=="function-expr"||fn.debugName||fn.closureIdentity||!fn.creationSite||
      at<0||st!==r.statement||st?.kind!=="expression-stmt")continue;
    const call=unparen(st.expression);
    if(call.kind!=="call"||call.open||call.args.length!==2||call.args[1]!==r.node||!call.evaluation||
      call.args[0]?.kind!=="identifier"||!owners.get(call.args[0])||
      call.callee.kind!=="property"||call.callee.name!=="insert"||call.callee.object.kind!=="identifier"||
      call.callee.object.name!=="table"||owners.has(call.callee.object)||
      call.evaluation.ownerProtoId!==fn.creationSite.ownerProtoId)continue;
    const id=fn.creationSite.ownerProtoId,p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n)continue;
    const origin=(pc:number|undefined)=>{const i=pc===undefined?undefined:n.instructions.find(x=>x.pc===pc);return i?.originalPc??i?.pc;};
    const code=p.instructions,pos=code.findIndex(i=>i.pc===origin(fn.creationSite!.pc)),create=code[pos];
    if(create?.opcode!==Opcode.NEWCLOSURE)continue;
    const child=raw.prototypes[p.childProtoIds[create.d]??-1];
    if(!child||child.numParams!==fn.params.length||child.isVararg!==fn.isVararg||child.debugName||
      !child.numUpvalues||child.numUpvalues>16)continue;
    const packet=pos+1+child.numUpvalues,[fast,move,load,invoke]=code.slice(packet,packet+4);
    const path=load&&p.constants[load.d],line=lineAt(p,create.pc),callLine=invoke&&lineAt(p,invoke.pc);
    if(fast?.opcode!==Opcode.FASTCALL2||fast.a!==BuiltinFunction.TABLE_INSERT||fast.aux!==create.a||
      load?.opcode!==Opcode.GETIMPORT||path?.kind!=="import"||path.path.join(".")!=="table.insert"||
      !invoke||!callOp(invoke.opcode)||invoke.a!==load.a||invoke.b!==3||invoke.c!==1||
      invoke.pc!==origin(call.evaluation.pc)||fast.jumpTarget!==invoke.pc+invoke.width||
      move?.opcode!==Opcode.MOVE||move.a!==invoke.a+1||move.b!==fast.b||move.b>=invoke.a||
      create.a!==invoke.a+2||line===undefined||callLine===undefined||callLine>line||
      lineAt(p,fast.pc)!==line||lineAt(p,move.pc)!==line||lineAt(p,load.pc)!==callLine||
      code.slice(pos+1,packet).some(i=>i.opcode!==Opcode.CAPTURE||i.a!==0||i.b>=invoke.a)||
      code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>create.pc&&i.jumpTarget<=invoke.pc)||
      p.locals.some(l=>l.register===create.a&&l.startPc<=invoke.pc&&l.endPc>create.pc))continue;
    const inside=new Set<object>(),pending:unknown[]=[fn.body];
    let fuel=10000;
    while(pending.length&&fuel-->0){
      const x=pending.pop();
      if(!x||typeof x!=="object"||inside.has(x))continue;
      inside.add(x);pending.push(...Object.values(x));
    }
    if(pending.length)continue;
    const captured=bindings.filter(x=>!inside.has(x.scope)&&x.reads.some(a=>inside.has(a.node)));
    if(captured.length!==child.numUpvalues||captured.some(x=>x.writes.length!==0))continue;
    const replaced:Statement=mapStatementExpressions(st,e=>rewriteExpression(e,x=>x===r.node?fn:x));
    if(replaced!==st)body.splice(at,2,replaced);
  }
  return ast;
}
