import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,lit,type Block,type Chunk,type Expression,type Statement,type LocalDeclaration} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type Fn = Extract<Expression,{kind:"function-expr"}>;
type Call = Extract<Expression,{kind:"call"}>;
type Site = {ownerProtoId:number; pc:number};

function walkObjects(root:unknown,visit:(node:object)=>void):void{
  const seen=new Set<object>();
  function walk(node:unknown):void{
    if(!node||typeof node!=="object"||seen.has(node))return;
    seen.add(node);visit(node);
    for(const child of Object.values(node))walk(child);
  }
  walk(root);
}

const exactName=(n:Expression|undefined,name:string):n is Extract<Expression,{kind:"identifier"}>=>
  n?.kind==="identifier"&&n.name===name;
const strip=(e:Expression|undefined):Expression|undefined=>e?.kind==="paren"?e.expression:e;
const asCall=(e:Expression|undefined):Call|undefined=>e?.kind==="call"&&!e.open?e:undefined;

/** An inlined recursive call can reuse a declared wrapper if its constant
 * branch performs exactly the same self-captured native closure invocation. */
export function restoreNativeGuardedRecursiveCalls(ast:Chunk,raw:BytecodeModule,layout:BytecodeModule):void{
  if(raw.typesVersion<2||!ast.body.statements.some(s=>s.kind==="function-decl"&&s.local&&
    !s.isVararg&&s.params.length===2&&s.body.statements.length===4))return;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["debug","getfenv","setfenv"].some(n=>globals.has(n)))return;
  const byDecl=new Map<object,typeof bindings>();
  const byName=new Map<string,typeof bindings>();
  for(const b of bindings){
    const decl=byDecl.get(b.declaration);
    const named=byName.get(b.name);
    if(decl)decl.push(b);else byDecl.set(b.declaration,[b]);
    if(named)named.push(b);else byName.set(b.name,[b]);
  }
  const physical=(site:Site):number|undefined=>{
    const i=layout.prototypes[site.ownerProtoId]?.instructions.find(op=>op.pc===site.pc);
    return i?.originalPc??i?.pc;
  };
  function constantClosure(p:Prototype, pc:number|undefined):number|undefined{
    const i=pc===undefined?undefined:p.instructions.find(i=>i.pc===pc);
    const k=p.constants[i?.constantIndex??-1];
    return i?.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
  }
  function definition(a:Statement|undefined,s:Statement|undefined){
    if(a?.kind!=="local"||a.names.length!==1||a.values.length||s?.kind!=="assign"||
       s.targets.length!==1||s.values.length!==1||!exactName(s.targets[0],a.names[0]!)||
       s.values[0]?.kind!=="function-expr")return;
    const fn=s.values[0];
    const b=byDecl.get(a)?.[0];
    if(!fn.creationSite||fn.params.length!==1||fn.isVararg||!b||
       b.writes.length!==1||b.writes[0]!.node!==s.targets[0])return;
    return {fn,b};
  }
  function packet(fn:Fn,c:Call){
    const cs=fn.creationSite,ev=c.evaluation;
    if(!cs||!ev||ev.ownerProtoId!==cs.ownerProtoId||c.args[0]?.kind!=="identifier"||
       c.args.length!==1||c.inlineForIdentity)return;
    const p=raw.prototypes[cs.ownerProtoId];
    if(!p||p.instructions.length>4096)return;
    const k=p.instructions.findIndex(i=>i.pc===physical(cs));
    if(k<0)return;
    const [make,cap,callee,arg,call]=p.instructions.slice(k,k+5);
    if(!make||cap?.capture?.type!==CaptureType.VAL||cap.capture.source!==make.a||
       callee?.opcode!==Opcode.MOVE||callee.b!==make.a||arg?.opcode!==Opcode.MOVE||arg.a!==callee.a+1||
       call?.opcode!==Opcode.CALL||call.a!==callee.a||call.b!==2||call.c!==2||call.pc!==physical(ev)||
       arg.b===make.a||arg.b===callee.a||callee.a===make.a||
       p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>make.pc&&i.jumpTarget<=call.pc))return;
    const id=constantClosure(p,make.pc);
    const child=id===undefined?undefined:raw.prototypes[id];
    if(id===undefined||child?.numParams!==1||child?.numUpvalues!==1||child.isVararg)return;
    if(ev.operandPcs[0]!==cs.pc)return;
    return {id,p,k,make,call,arg};
  }
  function privateReads(d:NonNullable<ReturnType<typeof definition>>,c:Call):boolean{
    const nodes=new Set<object>();walkObjects(d.fn.body,n=>nodes.add(n));
    const outside=d.b.reads.filter(r=>!nodes.has(r.node));
    return outside.length===1&&outside[0]!.node===c.callee;
  }
  const wrappers:Array<{name:string;child:number;flag:boolean;owner:number}>=[];
  function transform(block:Block):void{
    const s=block.statements;
    for(let i=0;i+2<s.length;i++){
      const def=definition(s[i],s[i+1]), consumer=s[i+2];
      if(!def||consumer?.kind!=="assign"||consumer.targets.length!==1||consumer.values.length!==1)continue;
      const c=asCall(consumer.values[0]);
      if(!c||!exactName(c.callee,def.b.name)||!privateReads(def,c))continue;
      const p=packet(def.fn,c);
      if(!p)continue;
      const candidates=wrappers.filter(w=>w.child===p.id&&w.owner!==p.p.id);
      if(candidates.length!==1)continue;
      consumer.values[0]={...c,callee:ident(candidates[0]!.name),args:[c.args[0]!,lit(candidates[0]!.flag)],evaluation:undefined,preserveBoundary:undefined};
      s.splice(i,2);
    }
  }
  const main=raw.prototypes[raw.mainProtoId];
  if(!main)return;
  for(const s of ast.body.statements){
    if(wrappers.length)walkObjects(s,node=>{
      if((node as {kind?:string}).kind==="block")transform(node as Block);
    });
    if(s.kind!=="function-decl"||!s.local||s.isVararg||s.params.length!==2||!s.creationSite||
       s.creationSite.ownerProtoId!==main.id||s.body.statements.length!==4||byName.get(s.name)?.length!==1||
       byDecl.get(s)?.find(b=>b.scope===ast.body)?.writes.length)continue;
    const [guard,decl,assign,ret]=s.body.statements;
    const def=definition(decl,assign), c=ret?.kind==="return"&&ret.values.length===1?asCall(strip(ret.values[0])):undefined;
    if(!def||!c||!exactName(c.callee,def.b.name)||!exactName(c.args[0],s.params[0]!)||!privateReads(def,c))continue;
    const p=packet(def.fn,c);
    if(!p||p.arg.b!==0||p.p.numParams!==2||p.p.numUpvalues!==0||
       constantClosure(main,physical(s.creationSite))!==p.p.id||p.k!==5)continue;
    const [test,lookup,move,shallow,early]=p.p.instructions;
    const exit=p.p.instructions[p.k+5];
    const shallowImport=p.p.constants[lookup?.constantIndex??-1];
    if(test?.opcode!==Opcode.JUMPIF||test.a!==1||test.jumpTarget!==p.make.pc||
       lookup?.opcode!==Opcode.GETIMPORT||shallowImport?.kind!=="import"||
       move?.opcode!==Opcode.MOVE||move.a!==lookup.a+1||move.b!==0||
       shallow?.opcode!==Opcode.CALL||shallow.a!==lookup.a||shallow.b!==2||shallow.c!==2||
       early?.opcode!==Opcode.RETURN||early.a!==shallow.a||early.b!==2||
       exit?.opcode!==Opcode.RETURN||exit.a!==p.call.a||exit.b!==2||p.p.instructions.at(-1)!==exit||
       guard?.kind!=="if"||guard.test.kind!=="unary"||guard.test.op!=="not"||
       !exactName(guard.test.argument,s.params[1]!)||guard.alternate||guard.branches.length||
       guard.consequent.statements.length!==1||guard.consequent.statements[0]?.kind!=="return")continue;
    wrappers.push({name:s.name,child:p.id,flag:true,owner:p.p.id});
  }
  if(!globals.has("type")||!globals.has("table"))return;
  if(globalWrites.has("type")||globalWrites.has("table"))return;

  const local=(s:Statement|undefined):LocalDeclaration|undefined=>
    s?.kind==="local"&&s.names.length===1&&s.values.length===1?s:undefined;
  const imports=(p:Prototype,k:number|undefined,...path:string[]):boolean=>{
    const v=p.constants[k??-1];return v?.kind==="import"&&v.path.length===path.length&&
      path.every((part,i)=>v.path[i]===part);
  };
  const returnOf=(s:Statement|undefined,name:string):boolean=>
    s?.kind==="return"&&s.values.length===1&&exactName(s.values[0],name);
  function proveScan(fn:Fn,alloc:Call,invoke:Call,depth:number,arg:number,seedAt:number,inline:boolean,lateDepth=false){
    if(!fn.creationSite||!alloc.evaluation||!invoke.evaluation||fn.params.length!==2||fn.isVararg)return;
    const ids=[fn.creationSite.ownerProtoId,alloc.evaluation.ownerProtoId,invoke.evaluation.ownerProtoId];
    if(ids.some(id=>id!==ids[0]))return;
    const p=raw.prototypes[ids[0]!];
    if(!p||p.numParams!==2||p.isVararg||p.instructions.length>32)return;
    const [lookup,len,allocCall,moveOrMake]=p.instructions.slice(seedAt,seedAt+4);
    if(lookup?.opcode!==Opcode.GETIMPORT||!imports(p,lookup.constantIndex,"table","create")||
       len?.opcode!==Opcode.LENGTH||len.a!==lookup.a+1||len.b!==arg||
       allocCall?.opcode!==Opcode.CALL||allocCall.a!==lookup.a||allocCall.b!==2||allocCall.c!==2||
       allocCall.pc!==physical(alloc.evaluation)||!moveOrMake)return;
    const result=inline?moveOrMake.a:lookup.a;
    if(inline&&(moveOrMake.opcode!==Opcode.MOVE||moveOrMake.b!==lookup.a))return;
    const [make,first,self,table,callee,receiver,zero,call,ret]=p.instructions.slice(seedAt+(inline?(lateDepth?5:4):3));
    if(make?.opcode!==Opcode.NEWCLOSURE||make.pc!==physical(fn.creationSite)||first?.capture?.type!==CaptureType.VAL||
       first.capture.source!==depth||self?.capture?.type!==CaptureType.VAL||self.capture.source!==make.a||
       table?.capture?.type!==CaptureType.VAL||table.capture.source!==result||
       callee?.opcode!==Opcode.MOVE||callee.b!==make.a||receiver?.opcode!==Opcode.MOVE||
       receiver.a!==callee.a+1||receiver.b!==arg||zero?.opcode!==Opcode.LOADN||zero.a!==callee.a+2||zero.d!==0||
       call?.opcode!==Opcode.CALL||call.a!==callee.a||call.b!==3||call.c!==1||call.pc!==physical(invoke.evaluation)||
       ret?.opcode!==Opcode.RETURN||ret.a!==result||ret.b!==2||p.instructions.at(-1)!==ret||
       new Set([depth,arg,make.a,result]).size!==4||
       p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>lookup.pc))return;
    const child=p.childProtoIds[make.d];
    if(child===undefined||raw.prototypes[child]?.numUpvalues!==3)return;
    return {p,child};
  }
  type Tail={fn:Fn;alloc:Call;scan:Call;query:Expression;exit:Extract<Statement,{kind:"return"}>};
  function tail(s:Statement[]):Tail|undefined{
    let result:LocalDeclaration|undefined, query:Expression|undefined;
    let decl:Statement|undefined, assign:Statement|undefined, invoke:Statement|undefined, exit:Statement|undefined;
    let capturedDecl:Statement|undefined,capturedWrite:Statement|undefined;
    if(s.length===6){
      const [initial,builder,outer,copy,call,ret]=s;
      result=local(builder);query=local(initial)?.values[0];
      decl=outer;assign=copy;invoke=call;exit=ret;
    }else if(s.length===5){
      const [builder,outer,scope,call,ret]=s;
      if(scope?.kind!=="do"||scope.body.statements.length!==3)return;
      [capturedDecl,capturedWrite,assign]=scope.body.statements;
      if(capturedDecl?.kind!=="local"||capturedDecl.names.length!==1||capturedDecl.values.length||
         capturedWrite?.kind!=="assign"||capturedWrite.values.length!==1||capturedWrite.targets.length!==1||
         !exactName(capturedWrite.targets[0],capturedDecl.names[0]!)||
         capturedWrite.values[0]?.kind!=="literal"||typeof capturedWrite.values[0].value!=="number")return;
      query=capturedWrite.values[0];result=local(builder);decl=outer;invoke=call;exit=ret;
    }
    if(!query||!result||decl?.kind!=="local"||decl.names.length!==1||decl.values.length||
       assign?.kind!=="assign"||assign.targets.length!==1||assign.values.length!==1||
       !exactName(assign.targets[0],decl.names[0]!)||assign.values[0]?.kind!=="function-expr"||
       invoke?.kind!=="expression-stmt"||exit?.kind!=="return"||!returnOf(exit,result.names[0]!))return;
    const fn=assign.values[0],bind=byDecl.get(decl)?.[0],alloc=asCall(result.values[0]),scan=asCall(invoke.expression);
    if(!bind||bind.writes.length!==1||bind.writes[0]!.node!==assign.targets[0]||!alloc||!scan||
       !exactName(scan.callee,decl.names[0]!)||scan.args.length!==2||
       scan.args[1]?.kind!=="literal"||scan.args[1].value!==0||
       scan.args[0]?.kind!=="identifier"||alloc.args.length!==1||alloc.args[0]?.kind!=="unary"||
       alloc.args[0].op!=="#"||!exactName(alloc.args[0].argument,scan.args[0].name))return;
    const nodes=new Set<object>();walkObjects(fn.body,n=>nodes.add(n));
    const external=bind.reads.filter(r=>!nodes.has(r.node));
    if(external.length!==1||external[0]!.node!==scan.callee)return;
    if(capturedDecl){
      const captured=byDecl.get(capturedDecl)?.[0];
      if(!captured||!captured.captured||captured.writes.length!==1||
         captured.writes[0]!.statement!==capturedWrite||captured.reads.some(r=>!nodes.has(r.node)))return;
    }
    return {fn,alloc,scan,query,exit};
  }
  const defaultWrappers:Array<{name:string;child:number;owner:number;defaultDepth:number}>=[];
  for(const s of ast.body.statements){
    if(s.kind!=="function-decl"||!s.local||s.isVararg||s.params.length!==2||!s.creationSite||
       s.creationSite.ownerProtoId!==main.id||byName.get(s.name)?.length!==1||
       byDecl.get(s)?.find(b=>b.scope===ast.body)?.writes.length)continue;
    const body=s.body.statements;
    if(body.length===6&&local(body[0])?.values[0]?.kind==="if-expr"){
      const t=tail(body);
      if(!t||!exactName(t.scan.args[0],s.params[0]!)||t.query.kind!=="if-expr"||t.query.branches.length||
         !exactName(t.query.consequent,s.params[1]!)||t.query.alternate.kind!=="literal"||
         typeof t.query.alternate.value!=="number"||t.query.test.kind!=="binary"||t.query.test.op!=="=="||
         t.query.test.left.kind!=="call"||!exactName(t.query.test.left.callee,"type")||
         t.query.test.left.args.length!==1||!exactName(t.query.test.left.args[0],s.params[1]!)||
         t.query.test.right.kind!=="literal"||t.query.test.right.value!=="number")continue;
      const native=proveScan(t.fn,t.alloc,t.scan,2,0,8,false);
      if(!native||native.p.numUpvalues!==0||constantClosure(main,physical(s.creationSite))!==native.p.id)continue;
      const [fast,move,lookup,call,test,incoming,skip,fallback]=native.p.instructions;
      const k=native.p.constants[test?.constantIndex??-1];
      if(fast?.opcode!==Opcode.FASTCALL1||fast.a!==40||fast.b!==1||fast.jumpTarget!==test?.pc||
         lookup?.opcode!==Opcode.GETIMPORT||!imports(native.p,lookup.constantIndex,"type")||
         move?.opcode!==Opcode.MOVE||move.a!==lookup.a+1||move.b!==1||
         call?.opcode!==Opcode.CALL||call.a!==lookup.a||call.b!==2||call.c!==2||
         test?.opcode!==Opcode.JUMPXEQKS||test.a!==call.a||((test.aux??0)>>>31)!==1||
         k?.kind!=="string"||k.value!=="number"||
         incoming?.opcode!==Opcode.MOVE||incoming.a!==2||incoming.b!==1||
         skip?.opcode!==Opcode.JUMP||skip.jumpTarget!==native.p.instructions[8]?.pc||
         fallback?.opcode!==Opcode.LOADN||fallback.a!==2||fallback.d!==t.query.alternate.value||
         test.jumpTarget!==fallback.pc)continue;
      defaultWrappers.push({name:s.name,child:native.child,owner:native.p.id,defaultDepth:fallback.d});
    }else if((body.length===6||body.length===7)&&defaultWrappers.length){
      const initial=local(body[0]), t=tail(body.slice(1)), producer=asCall(initial?.values[0]);
      if(!initial||!producer?.evaluation||!t||t.query.kind!=="literal"||typeof t.query.value!=="number"||
         !exactName(t.scan.args[0],initial.names[0]!))continue;
      const rawOwner=raw.prototypes[producer.evaluation.ownerProtoId];
      const [up,m1,m2,first,after]=rawOwner?.instructions??[];
      const late=after?.opcode===Opcode.GETIMPORT;
      const depth=late?rawOwner?.instructions[8]:after;
      if(!rawOwner||constantClosure(main,physical(s.creationSite))!==rawOwner.id||
         up?.opcode!==Opcode.GETUPVAL||m1?.opcode!==Opcode.MOVE||m1.a!==up.a+1||m1.b!==0||
         m2?.opcode!==Opcode.MOVE||m2.a!==up.a+2||m2.b!==1||
         first?.opcode!==Opcode.CALL||first.a!==up.a||first.b!==3||first.c!==2||first.pc!==physical(producer.evaluation)||
         depth?.opcode!==Opcode.LOADN||depth.d!==t.query.value)continue;
      const native=proveScan(t.fn,t.alloc,t.scan,depth.a,first.a,late?4:5,true,late);
      if(!native||native.p!==rawOwner)continue;
      const candidates=defaultWrappers.filter(w=>w.child===native.child&&w.owner!==native.p.id&&w.defaultDepth===depth.d);
      if(candidates.length!==1)continue;
      body.splice(1,body.length-1,{...t.exit,values:[{kind:"paren",expression:{kind:"call",callee:ident(candidates[0]!.name),
        args:[ident(initial.names[0]!)],open:false}}],nativeReturn:undefined});
    }
  }
}
