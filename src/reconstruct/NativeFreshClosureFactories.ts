import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Block,Chunk,Expression,FunctionDeclaration,FunctionExpression,LocalDeclaration,Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";

type Fn=FunctionDeclaration|FunctionExpression;

/** Reuse an already-native, private factory when a single sibling NEWCLOSURE
 * has the same prototype and an otherwise unobservable fresh literal cell.
 * A reused function value is not a reused closure object. */
export function reuseFreshClosureFactories(ast:Chunk,module:BytecodeModule):void {
  reuseNumericIteratorFactories(ast,module);
  function site(fn:Fn) {
    const origin=fn.creationSite;
    const owner=origin && module.prototypes[origin.ownerProtoId];
    const at=owner?.instructions.findIndex(i=>i.pc===origin?.pc)??-1;
    if(!owner || at<0)return;
    const op=owner.instructions[at]!;
    let child:number|undefined;
    if(op.opcode===Opcode.NEWCLOSURE) child=owner.childProtoIds[op.d];
    else if(op.opcode===Opcode.DUPCLOSURE) {
      const k=owner.constants[op.d];
      if(k?.kind==="closure")child=k.protoId;
    }
    return child===undefined?undefined:{child,op,cap:owner.instructions[at+1],owner};
  }
  function literal(local:LocalDeclaration) {
    const v=local.values[0];
    return local.names.length===1 && local.values.length===1 && v?.kind==="literal" &&
      (typeof v.value==="number" || typeof v.value==="boolean" || typeof v.value==="string" || v.value===null)
      ? v : undefined;
  }
  function descendants(root:Block):Set<object> {
    const seen=new Set<object>();
    function visit(v:unknown) {
      if(!v || typeof v!=="object" || seen.has(v))return;
      seen.add(v);for(const c of Object.values(v))visit(c);
    }
    visit(root);return seen;
  }
  function refAtom(cap:DecodedInstruction|undefined):number|undefined {
    return cap?.capture?.type===CaptureType.REF ? cap.capture.source:undefined;
  }
  const owners=new Map<number,number>();
  let nativeSiblings=false;
  for(const owner of module.prototypes) {
    for(const op of owner.instructions) {
      if(op.opcode!==Opcode.NEWCLOSURE)continue;
      const child=owner.childProtoIds[op.d];
      if(child===undefined || module.prototypes[child]?.numUpvalues!==1)continue;
      const before=owners.get(child);
      if(before!==undefined && before!==owner.id)nativeSiblings=true;
      owners.set(child,owner.id);
    }
  }
  if(!nativeSiblings)return;
  const {bindings,globals}=analyzeBindings(ast.body);
  // Environments or stack inspection can distinguish an extra source call.
  if(["getfenv","setfenv","debug"].some(n=>globals.has(n)))return;
  const statements=ast.body.statements;
  for(let i=1;i<statements.length;i++){
    const local=statements[i-1], create=statements[i];
    if(local?.kind!=="local" || create?.kind!=="local" || create.names.length!==1 ||
       create.values.length!==1 || create.values[0]?.kind!=="function-expr")continue;
    const value=literal(local), inner=create.values[0], original=site(inner);
    if(!value || !original || original.op.opcode!==Opcode.NEWCLOSURE ||
       module.prototypes[original.child]?.numUpvalues!==1 || refAtom(original.cap)===undefined)continue;
    const cells=bindings.filter(b=>b.declaration===local);
    if(cells.length!==1 || !cells[0]!.captured)continue;
    const uses=descendants(inner.body);
    if(![...cells[0]!.reads,...cells[0]!.writes].every(r=>uses.has(r.node)))continue;
    const candidate=statements.slice(0,i-1).filter((f):f is FunctionDeclaration=>
      f.kind==="function-decl" && f.local && !f.params.length && !f.isVararg &&
      f.body.statements.length===2);
    const factories=candidate.filter(f=>{
      const [seed,ret]=f.body.statements;
      if(seed?.kind!=="local" || ret?.kind!=="return" || ret.values.length!==1 ||
         ret.values[0]?.kind!=="function-expr" || !Object.is(literal(seed)?.value,value.value))return false;
      const make=site(f), nested=site(ret.values[0]);
      if(!make || !nested || module.prototypes[make.child]?.numUpvalues!==0 ||
         nested.owner.id!==make.child || nested.child!==original.child ||
         nested.op.opcode!==Opcode.NEWCLOSURE || refAtom(nested.cap)===undefined) return false;
      const bind=bindings.filter(b=>b.declaration===f && b.declarationIndex===undefined);
      if(bind.length!==1 || bind[0]!.reads.length || bind[0]!.writes.length ||
         bindings.filter(b=>b.scope===ast.body && b.name===f.name).length!==1)return false;
      const owned=bindings.filter(b=>b.declaration===seed);
      if(owned.length!==1 || !owned[0]!.captured)return false;
      const nodes=descendants(ret.values[0].body);
      return [...owned[0]!.reads,...owned[0]!.writes].every(r=>nodes.has(r.node));
    });
    if(factories.length!==1)continue;
    const name=factories[0]!.name;
    create.values=[{kind:"call",callee:{kind:"identifier",name},args:[],open:false,inlineForIdentity:true}];
    statements.splice(i-1,1);
    i--;
  }
}

/** A retained one-literal-argument factory can own the exact same iterator
 * prototype as a native expanded NEWCLOSURE. Refuse cached closures and
 * arbitrary argument initialization. Restore the fresh REF cell and VAL
 * parameter from their actual capture slots, not debug variable spellings. */
function reuseNumericIteratorFactories(ast:Chunk,module:BytecodeModule):void {
  function relevant(block:Block):boolean {
    const parent=block.statements;
    return parent.some((st,i)=>{
      const maybeClosure=parent[i-2];
      return st.kind==="generic-for"&&(st.iterators[0]?.kind==="function-expr"||
        st.iterators[0]?.kind==="identifier"&&maybeClosure?.kind==="local"&&maybeClosure.values[0]?.kind==="function-expr") ||
        st.kind==="do"&&st.body.statements.length===1&&st.body.statements[0]?.kind==="function-decl"&&parent[i+1]?.kind==="do";
    });
  }
  const blocks:Block[]=[ast.body], candidates:Block[]=[], seen=new Set<Block>();
  while(blocks.length){
    const block=blocks.pop()!;
    if(seen.has(block)||seen.size>=16000)return;
    seen.add(block);
    if(relevant(block))candidates.push(block);
    for(const st of block.statements){
      // Recursion follows only block roles in this activation. It never
      // introduces a capture of a factory across a function body.
      if(st.kind==="if"){
        blocks.push(st.consequent);
        if(st.alternate)blocks.push(st.alternate);
        for(const branch of st.branches)blocks.push(branch.body);
      }else if(st.kind==="do"||st.kind==="numeric-for"||st.kind==="generic-for"||
        st.kind==="while"||st.kind==="repeat")blocks.push(st.body);
    }
  }
  if(!candidates.length)return;
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","debug","collectgarbage"].some(name=>globals.has(name)))return;
  const duplicates=new Map<string,number>();
  const declarations=new Map<object,typeof bindings>();
  const useOwner=new Map<object,LexicalBinding>();
  for(const b of bindings){
    for(const ref of [...b.reads,...b.writes])useOwner.set(ref.node,b);
    duplicates.set(b.name,(duplicates.get(b.name)??0)+1);
    const group=declarations.get(b.declaration)??[];
    group.push(b);declarations.set(b.declaration,group);
  }
  function at(fn:Fn) {
    const site=fn.creationSite, owner=site && module.prototypes[site.ownerProtoId];
    const index=owner?.instructions.findIndex(i=>i.pc===site?.pc)??-1;
    const op=owner?.instructions[index];
    if(!owner||index<0||!op||op.opcode!==Opcode.NEWCLOSURE&&op.opcode!==Opcode.DUPCLOSURE)return;
    const k=owner.constants[op.d];
    const child=op.opcode===Opcode.NEWCLOSURE?owner.childProtoIds[op.d]:k?.kind==="closure"?k.protoId:undefined;
    return child===undefined?undefined:{owner,child,index,op};
  }
  function fenced(node:object, into:Block):boolean {
    const queue:unknown[]=[into], refs=new Set<object>();
    while(queue.length){
      if(refs.size>256)return false;
      const x=queue.pop();
      if(!x||typeof x!=="object"||refs.has(x))continue;
      refs.add(x);
      for(const value of Object.values(x))if(value&&typeof value==="object")queue.push(value);
    }
    const bindings=declarations.get(node);
    return bindings?.length===1 && bindings[0]!.captured &&
      [...bindings[0]!.reads,...bindings[0]!.writes].every(r=>refs.has(r.node));
  }
  /** Native child identity does not by itself certify that a particular
   * reconstructed body is ready to be called. Verify the two printed
   * bodies too: they may differ only by REF binder and the folded VAL.
   * Unsupported effects/locals stop this conservative comparison. */
  function comparableWorker(
    left:Block,right:Block,leftRef:LexicalBinding,rightRef:LexicalBinding,param:LexicalBinding,value:number,
  ):boolean {
    let budget=512;
    function unwrap(x:Expression):Expression {
      while(x.kind==="paren"&&--budget>0)x=x.expression;
      return x;
    }
    function expr(a:Expression,b:Expression,depth:number):boolean {
      if(--budget<0||depth>24)return false;
      a=unwrap(a);b=unwrap(b);
      if(a.kind==="identifier"){
        const owner=useOwner.get(a);
        return owner===leftRef ? b.kind==="identifier"&&useOwner.get(b)===rightRef :
          owner===param && b.kind==="literal"&&Object.is(value,b.value);
      }
      if(a.kind==="literal")return b.kind==="literal"&&Object.is(a.value,b.value);
      if(a.kind==="unary")return b.kind==="unary"&&a.op===b.op&&(a.op==="-"||a.op==="not")&&expr(a.argument,b.argument,depth+1);
      if(a.kind==="binary")return b.kind==="binary"&&a.op===b.op&&a.op!==".."&&
        expr(a.left,b.left,depth+1)&&expr(a.right,b.right,depth+1);
      return false;
    }
    function body(a:Block,b:Block,depth:number):boolean {
      if(--budget<0||depth>24||a.statements.length!==b.statements.length)return false;
      return a.statements.every((st,i)=>{
        if(--budget<0)return false;
        const v=b.statements[i]!;
        if(st.kind==="compound-assign"&&v.kind==="compound-assign")
          return st.op===v.op&&useOwner.get(st.target)===leftRef&&useOwner.get(v.target)===rightRef&&expr(st.value,v.value,0);
        if(st.kind==="assign"&&v.kind==="assign")
          return st.targets.length===1&&v.targets.length===1&&st.values.length===1&&v.values.length===1&&
            useOwner.get(st.targets[0]!)===leftRef&&useOwner.get(v.targets[0]!)===rightRef&&expr(st.values[0]!,v.values[0]!,0);
        if(st.kind==="return"&&v.kind==="return")
          return st.values.length===v.values.length&&st.values.every((e,k)=>expr(e,v.values[k]!,0));
        if(st.kind==="if"&&v.kind==="if")
          return st.branches.length===v.branches.length&&!!st.alternate===!!v.alternate&&expr(st.test,v.test,0)&&
            body(st.consequent,v.consequent,depth+1)&&
            st.branches.every((br,k)=>expr(br.test,v.branches[k]!.test,0)&&body(br.body,v.branches[k]!.body,depth+1))&&
            (!st.alternate||body(st.alternate,v.alternate!,depth+1));
        return false;
      });
    }
    return body(left,right,0)&&budget>=0;
  }
  type Factory=FunctionDeclaration;
  const rawEntries=new Map<number,ReadonlySet<number>>();
  function parameterized(factory:Factory, seed:LocalDeclaration, introduced:FunctionExpression):
      Extract<Expression,{kind:"call"}>|undefined {
    if(!factory.local||factory.isVararg||factory.params.length!==1||
        duplicates.get(factory.name)!==1||globals.has(factory.name)||factory.body.statements.length!==2||
        seed.names.length!==1||seed.values.length!==1)return;
    const initial=seed.values[0];
    const [madeSeed,returned]=factory.body.statements;
    if(initial?.kind!=="literal"||typeof initial.value!=="number"||
        madeSeed?.kind!=="local"||madeSeed.values.length!==1||madeSeed.values[0]?.kind!=="literal"||
        !Object.is(madeSeed.values[0].value,initial.value)||
        returned?.kind!=="return"||returned.values.length!==1||returned.values[0]?.kind!=="function-expr")return;
    const made=returned.values[0], definition=at(factory), templ=at(made), orig=at(introduced);
    if(!definition||!templ||!orig||templ.owner.id!==definition.child||orig.owner.id!==definition.owner.id||
        orig.index<=definition.index||orig.op.opcode!==Opcode.NEWCLOSURE||templ.op.opcode!==Opcode.NEWCLOSURE||
        orig.child!==templ.child||module.prototypes[orig.child]?.numUpvalues!==2||
        templ.owner.numUpvalues!==0||templ.owner.numParams!==1)return;
    const owner=declarations.get(factory)?.find(b=>b.scope!==factory.body);
    if(!owner||owner.reads.length||owner.writes.length||
        !fenced(seed,introduced.body)||!fenced(madeSeed,made.body))return;
    const [value,make,refCell,valParam,close,ret]=templ.owner.instructions;
    if(templ.owner.instructions.length!==6||value?.opcode!==Opcode.LOADN||!Object.is(value.d,initial.value)||
        value.a===0||make!==templ.op||make.a===0||make.a===value.a||refCell?.opcode!==Opcode.CAPTURE||
        refCell.capture?.type!==CaptureType.REF||refCell.capture.source!==value.a||
        valParam?.opcode!==Opcode.CAPTURE||valParam.capture?.type!==CaptureType.VAL||valParam.capture.source!==0||
        close?.opcode!==Opcode.CLOSEUPVALS||close.a!==value.a||ret?.opcode!==Opcode.RETURN||
        ret.a!==make.a||ret.b!==2)return;
    const [fresh,arg,op,capRef,capVal,st,idx,shut,prep]=orig.owner.instructions.slice(orig.index-2,orig.index+7);
    if(!fresh||!arg||fresh.opcode!==Opcode.LOADN||!Object.is(fresh.d,initial.value)||
        arg.opcode!==Opcode.LOADN||fresh.a===arg.a||op!==orig.op||
        [op.a,op.a+1,op.a+2].includes(fresh.a)||[op.a,op.a+1,op.a+2].includes(arg.a)||
        capRef?.opcode!==Opcode.CAPTURE||capRef.capture?.type!==CaptureType.REF||capRef.capture.source!==fresh.a||
        capVal?.opcode!==Opcode.CAPTURE||capVal.capture?.type!==CaptureType.VAL||capVal.capture.source!==arg.a||
        st?.opcode!==Opcode.LOADNIL||st.a!==op.a+1||idx?.opcode!==Opcode.LOADNIL||idx.a!==op.a+2||
        shut?.opcode!==Opcode.CLOSEUPVALS||shut.a!==fresh.a||prep?.opcode!==Opcode.FORGPREP||prep.a!==op.a)return;
    let entries=rawEntries.get(orig.owner.id);
    if(!entries){
      entries=new Set(orig.owner.instructions.flatMap(ins=>ins.jumpTarget===undefined?[]:[ins.jumpTarget]));
      rawEntries.set(orig.owner.id,entries);
    }
    if([arg,op,capRef,capVal,st,idx,shut,prep].some(ins=>entries.has(ins.pc)))return;
    const nworker=module.prototypes[orig.child];
    if(!nworker||nworker.numParams!==made.params.length||nworker.numParams!==introduced.params.length||
       nworker.isVararg!==made.isVararg||nworker.isVararg!==introduced.isVararg)return;
    const leftRef=declarations.get(madeSeed)?.[0],rightRef=declarations.get(seed)?.[0];
    const param=declarations.get(factory)?.find(b=>b.scope===factory.body&&b.declarationIndex===0);
    if(!leftRef||!rightRef||!param||param.writes.length||
       !comparableWorker(made.body,introduced.body,leftRef,rightRef,param,arg.d))return;
    return {kind:"call",callee:{kind:"identifier",name:factory.name},args:[{kind:"literal",value:arg.d}],open:false};
  }
  /** The recovered AST may park the closure in a local before the empty
   * accumulator declaration, although the native allocation was first.
   * Recover the header form only when the exact native table site is the
   * straight-line predecessor of the iterator packet. Do not reorder two
   * allocations simply because they happen to look pure in source. */
  function nativeTableFirst(factory:Factory,worker:FunctionExpression,table:Statement|undefined):boolean {
    if(table?.kind!=="local"||table.names.length!==1||table.values.length!==1||table.preserveEvaluationOrder)return false;
    const value=table.values[0];
    if(value?.kind!=="table"||value.fields.length!==0||!value.nativeTableSite)return false;
    const workerSite=at(worker), factorySite=at(factory);
    if(!workerSite||!factorySite||workerSite.owner!==factorySite.owner||workerSite.index!==factorySite.index+4)return false;
    const alloc=workerSite.owner.instructions[workerSite.index-3];
    const seed=workerSite.owner.instructions[workerSite.index-2];
    const arg=workerSite.owner.instructions[workerSite.index-1];
    const site=value.nativeTableSite;
    if(!alloc||!seed||!arg||alloc.opcode!==Opcode.NEWTABLE||alloc.b!==0||alloc.aux!==0||
        site.ownerProtoId!==workerSite.owner.id||site.register!==alloc.a||site.pc!==(alloc.originalPc??alloc.pc)||
        [seed.a,arg.a,workerSite.op.a,workerSite.op.a+1,workerSite.op.a+2].includes(alloc.a))return false;
    const entries=rawEntries.get(workerSite.owner.id);
    return !!entries && !entries.has(alloc.pc) && !entries.has(seed.pc);
  }
  function isIteratorUse(aliasDecl:LocalDeclaration,loop:Statement|undefined):loop is Extract<Statement,{kind:"generic-for"}> {
    const alias=declarations.get(aliasDecl)?.[0], ref=alias?.reads[0];
    return !!alias&&!alias.captured&&!alias.writes.length&&alias.reads.length===1&&!!ref&&
      loop?.kind==="generic-for"&&ref.statement===loop&&loop.iterators.length===1&&loop.iterators[0]===ref.node;
  }
  // Analyze each lexical block afresh, never inheriting a matching
  // declaration through an unrelated branch or child scope.
  for(const scope of candidates.reverse()){
    const parent=scope.statements;
    const visible:Factory[]=[];
    for(let i=0;i<parent.length;i++){
      const prior=parent[i-1], current=parent[i];
      if(current?.kind==="function-decl"&&current.local&&current.params.length===1 &&
         current.body.statements.length===2&&current.body.statements[1]?.kind==="return"&&
         current.body.statements[1].values[0]?.kind==="function-expr") {
        if(visible.length<16)visible.push(current);
        continue;
      }
      if(prior?.kind==="local"&&current?.kind==="generic-for"&&current.iterators.length===1&&
         current.iterators[0]?.kind==="function-expr") {
        const expr=current.iterators[0], matches=visible.flatMap(f=>parameterized(f,prior,expr)??[]);
        if(matches.length===1){
          current.iterators=[matches[0]!];
          parent.splice(i-1,1);
          i--;
        }
        continue;
      }
      if(prior?.kind==="local"&&current?.kind==="local"&&current.names.length===1&&current.values.length===1&&
          current.values[0]?.kind==="function-expr"&&prior.names.length===1&&prior.values.length===1){
        const bodyLoop=parent[i+2], worker=current.values[0];
        if(isIteratorUse(current,bodyLoop)){
          const matches=visible.flatMap(factory=>{
            const call=parameterized(factory,prior,worker);
            return call&&nativeTableFirst(factory,worker,parent[i+1])?[call]:[];
          });
          if(matches.length===1){
            bodyLoop.iterators=[matches[0]!];
            parent.splice(i-1,2);
            i--;
            continue;
          }
        }
      }
      if(prior?.kind!=="do"||current?.kind!=="do"||prior.body.statements.length!==1)continue;
      const factory=prior.body.statements[0];
      const body=current.body.statements;
      const [seed,iterator]=body;
      if(factory?.kind!=="function-decl"||seed?.kind!=="local"||iterator?.kind!=="local"||
         iterator.names.length!==1||iterator.values.length!==1||iterator.values[0]?.kind!=="function-expr")continue;
      const alias=declarations.get(iterator)?.[0], ref=alias?.reads[0];
      if(!alias||alias.captured||alias.writes.length||alias.reads.length!==1||
          !ref||ref.statement.kind!=="generic-for"||ref.statement.iterators.length!==1||
          ref.statement.iterators[0]!==ref.node||!body.includes(ref.statement))continue;
      const call=parameterized(factory,seed,iterator.values[0]);
      if(!call)continue;
      if(body[3]===ref.statement && nativeTableFirst(factory,iterator.values[0],body[2])){
        ref.statement.iterators=[call];
        body.splice(0,2,factory);
      }else{
        iterator.values=[call];
        body.splice(0,1,factory);
      }
      parent.splice(i-1,1);
      i--;
    }
  }
}
