import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Loop=Extract<Statement,{kind:"while"}>;
type Local=Extract<Statement,{kind:"local"}>;
const isLit=(expr:Expression|undefined,value:unknown)=>expr?.kind==="literal"&&Object.is(expr.value,value);

/** Restore a native inlined traversal that uses a private cursor, performs two
 * precise field lookups in order, and returns as soon as a comparison matches.
 * The proof includes all native edges and register relationships; an
 * AST resemblance, common function name, or debug line alone isn't enough. */
export function recoverNativePropertyLoopRegions(ast:Chunk,mod:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const unchanged={ast,requiresOptimization2:false};
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","require","debug","_G"].some(name=>globals.has(name)))return unchanged;
  const byRef=new Map<Expression,LexicalBinding|null>(),byDecl=new Map<object,LexicalBinding[]>();
  const counts=new Map<string,number>();
  for(const b of bindings){
    counts.set(b.name,(counts.get(b.name)??0)+1);
    for(const r of [...b.reads,...b.writes])byRef.set(r.node,byRef.has(r.node)&&byRef.get(r.node)!==b?null:b);
    const related=byDecl.get(b.declaration)??[];related.push(b);byDecl.set(b.declaration,related);
  }
  const infoCache=new Map<number,ReturnType<typeof info>>();
  function info(id:number){
    const p=mod.prototypes[id],raw=p&&normalizationSource(p);
    if(!p||!raw?.lineInfo||p.maxStackSize>100||p.instructions.length>20_000)return;
    const positions=new Map(raw.instructions.map((op,i)=>[op.pc,i]));
    const rawPc=new Map(p.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const index=(pc:number)=>positions.get(rawPc.get(pc)??-1);
    return {raw,index,rawIndex:(pc:number)=>positions.get(pc),ops:raw.instructions};
  }
  function at(id:number){
    if(!infoCache.has(id))infoCache.set(id,info(id));
    return infoCache.get(id);
  }
  const key=(p:Prototype,index:number|undefined)=>{
    const constant=p.constants[index??-1];
    return constant?.kind==="string"?constant.value:undefined;
  };
  const simpleNil=(guard:Expression,cursor:LexicalBinding)=>
    guard.kind==="binary"&&guard.op==="~="&&byRef.get(guard.left)===cursor&&isLit(guard.right,null);
  function shape(loop:Loop,cursor:LexicalBinding){
    const [guard,update]=loop.body.statements;
    if(!simpleNil(loop.test,cursor)||loop.body.statements.length!==2||
       guard?.kind!=="if"||guard.branches.length||guard.alternate||
       update?.kind!=="assign"||update.targets.length!==1||byRef.get(update.targets[0]!)!==cursor||
       update.values.length!==1)return;
    const test=guard.test,next=update.values[0]!;
    if(test.kind!=="binary"||test.op!=="=="||test.left.kind!=="property"||
       byRef.get(test.left.object)!==cursor||next.kind!=="property"||byRef.get(next.object)!==cursor)return;
    return {guard,test,update,lookup:test.left.name,follow:next.name,comparison:test.right};
  }
  type Helper={fn:Fn;proto:Prototype;lines:number[];lookup:string;follow:string;index:number};
  const helpers:Helper[]=[];
  for(const [index,s] of ast.body.statements.entries()){
    if(s.kind!=="function-decl"||!s.local||s.params.length!==2||s.isVararg||counts.get(s.name)!==1||!s.creationSite||
       s.body.statements.length!==2)continue;
    const decl=byDecl.get(s)?.find(b=>b.scope===ast.body),formals=byDecl.get(s)?.filter(b=>b.scope===s.body);
    const cursor=formals?.find(b=>b.declarationIndex===0),param=formals?.find(b=>b.declarationIndex===1);
    if(!decl||decl.writes.length||!cursor||!param||cursor.captured||param.captured||cursor.writes.length!==1||param.writes.length)continue;
    const parent=at(s.creationSite.ownerProtoId),ix=parent?.index(s.creationSite.pc);
    if(!parent||ix===undefined)continue;
    const create=parent.ops[ix]!,constant=parent.raw.constants[create.d];
    const id=create.opcode===Opcode.DUPCLOSURE&&constant?.kind==="closure"?constant.protoId:
      create.opcode===Opcode.NEWCLOSURE?parent.raw.childProtoIds[create.d]:undefined;
    const proto=id===undefined?undefined:at(id)?.raw;
    if(!proto||proto.numUpvalues||proto.numParams!==2||proto.instructions.length!==9)continue;
    const [loop,end]=s.body.statements;
    if(loop?.kind!=="while"||end?.kind!=="return"||end.values.length!==1||!isLit(end.values[0],false))continue;
    const matched=shape(loop,cursor),ret=matched?.guard.consequent.statements[0];
    if(!matched||byRef.get(matched.comparison)!==param||matched.guard.consequent.statements.length!==1||
       ret?.kind!=="return"||ret.values.length!==1||!isLit(ret.values[0],true))continue;
    const [nil,get,eq,yes,exit,next,back,no,stop]=proto.instructions as unknown as [
      (typeof proto.instructions)[number],(typeof proto.instructions)[number],(typeof proto.instructions)[number],
      (typeof proto.instructions)[number],(typeof proto.instructions)[number],(typeof proto.instructions)[number],
      (typeof proto.instructions)[number],(typeof proto.instructions)[number],(typeof proto.instructions)[number]];
    if(nil.opcode!==Opcode.JUMPXEQKNIL||nil.a!==0||nil.aux!==0||nil.jumpTarget!==no.pc||
       get.opcode!==Opcode.GETTABLEKS||get.a<2||get.b!==0||key(proto,get.constantIndex)!==matched.lookup||
       eq.opcode!==Opcode.JUMPIFNOTEQ||eq.a!==get.a||eq.uses[1]!==1||eq.jumpTarget!==next.pc||
       yes.opcode!==Opcode.LOADB||yes.a===0||yes.b!==1||yes.c!==0||
       exit.opcode!==Opcode.RETURN||exit.a!==yes.a||exit.b!==2||
       next.opcode!==Opcode.GETTABLEKS||next.a!==0||next.b!==0||key(proto,next.constantIndex)!==matched.follow||
       back.opcode!==Opcode.JUMPBACK||back.jumpTarget!==nil.pc||
       no.opcode!==Opcode.LOADB||no.b!==0||no.c!==0||
       stop.opcode!==Opcode.RETURN||stop.a!==no.a||stop.b!==2)continue;
    const lines=[nil,get,eq,yes,next,back,no].map(o=>lineAt(proto,o.pc)??0);
    if(lines.includes(0)||new Set(lines).size<4)continue;
    helpers.push({fn:s,proto,lines,lookup:matched.lookup,follow:matched.follow,index});
  }
  if(!helpers.length)return unchanged;
  const positions=new Map<Block,number>();
  // Establish lexical dominance of the helper's top-level declaration.
  const track=(value:unknown,owner:number)=>{
    if(!value||typeof value!=="object")return;
    if((value as Block).kind==="block")positions.set(value as Block,owner);
    for(const child of Object.values(value))track(child,owner);
  };
  ast.body.statements.forEach((s,index)=>track(s,index));
  const rootRows=new Map(ast.body.statements.map((s,i)=>[s,i]));
  let changed=0;
  const result=rewriteBlocks(ast.body,(b,isRoot)=>{
    const owner=positions.get(b);
    if(owner===undefined&&(!isRoot||!b.statements.some(s=>rootRows.has(s))))return b;
    let edited=false;
    const list:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const init=b.statements[i]!,flag=b.statements[i+1],loop=b.statements[i+2],tail=b.statements[i+3];
      const single=(s:Statement|undefined):s is Local=>s?.kind==="local"&&s.names.length===1&&s.values.length===1;
      if(!single(init)||!single(flag)||loop?.kind!=="while"||changed>=20||
         init.values[0]?.kind!=="identifier"||!byRef.get(init.values[0])||
         !isLit(flag.values[0],false)&&!isLit(flag.values[0],true)){list.push(init);continue;}
      const cursor=byDecl.get(init)?.[0],status=byDecl.get(flag)?.[0],latched=isLit(flag.values[0],true);
      if(!cursor||!status||cursor.captured||status.captured||cursor.writes.length!==1||
         cursor.reads.length!==3||status.writes.length!==1||!status.reads.length){list.push(init);continue;}
      const matched=shape(loop,cursor),test=matched?.test,argument=matched?.comparison;
      const arms=matched?.guard.consequent.statements,store=arms?.[0],evidence=test?.nativeComparisonOrigin;
      const output=store?.kind==="assign"&&store.targets.length===1?byRef.get(store.targets[0]!):undefined;
      const latch=latched?arms?.[1]:undefined;
      const exitAssign=latched&&tail?.kind==="if"&&tail.test.kind==="identifier"&&byRef.get(tail.test)===status&&
        !tail.branches.length&&!tail.alternate&&tail.consequent.statements.length===1?
        tail.consequent.statements[0]:undefined;
      const provesLatch=Boolean(latched&&output&&output!==status&&output!==cursor&&!output.captured&&
        status.reads.length===1&&arms?.length===3&&arms[2]?.kind==="break"&&
        latch?.kind==="assign"&&latch.targets.length===1&&byRef.get(latch.targets[0]!)===status&&
        latch.values.length===1&&isLit(latch.values[0],false)&&exitAssign?.kind==="assign"&&exitAssign.targets.length===1&&
        byRef.get(exitAssign.targets[0]!)===output&&exitAssign.values.length===1&&isLit(exitAssign.values[0],false));
      const inputArg=argument&&byRef.get(argument);
      const constant=argument?.kind==="literal"&&typeof argument.value==="string"?argument.value:undefined;
      const stable=argument?.kind==="identifier"&&inputArg&&!inputArg.writes.length&&!inputArg.captured&&inputArg!==cursor&&inputArg!==status;
      if(!matched||!evidence||!argument||!stable&&constant===undefined||
         (latched?!provesLatch:arms?.length!==2||arms[1]?.kind!=="break"||output!==status)||
         store?.kind!=="assign"||store.targets.length!==1||
         store.values.length!==1||!isLit(store.values[0],true)){
        list.push(init);continue;
      }
      const p=at(evidence.prototypeId),comparison=p?.index(evidence.pc);
      if(!p||comparison===undefined||comparison<3||comparison+5>=p.ops.length||
         init.definition?.prototypeId!==evidence.prototypeId){list.push(init);continue;}
      const move=p.ops[comparison-3]!,nil=p.ops[comparison-2]!,field=p.ops[comparison-1]!,eq=p.ops[comparison]!;
      const yes=p.ops[comparison+1]!,jump=p.ops[comparison+2]!,next=p.ops[comparison+3]!,back=p.ops[comparison+4]!,no=p.ops[comparison+5]!,join=p.ops[comparison+6];
      const comparator=constant!==undefined?
        eq.opcode===Opcode.JUMPXEQKS&&eq.aux!==undefined&&eq.aux>>>31===1&&key(p.raw,eq.constantIndex)===constant:
        eq.opcode===Opcode.JUMPIFNOTEQ&&eq.uses[1]!==field.a&&eq.uses[1]!==move.a;
      if(!join||move.opcode!==Opcode.MOVE||p.rawIndex(init.definition.pc)!==comparison-3||
         move.a!==init.definition.register||nil.opcode!==Opcode.JUMPXEQKNIL||nil.a!==move.a||nil.aux!==0||nil.jumpTarget!==no.pc||
         field.opcode!==Opcode.GETTABLEKS||field.b!==move.a||key(p.raw,field.constantIndex)!==matched.lookup||
         !comparator||eq.a!==field.a||eq.jumpTarget!==next.pc||
         yes.opcode!==Opcode.LOADB||yes.b!==1||yes.c!==0||yes.a===move.a||
         jump.opcode!==Opcode.JUMP||jump.jumpTarget!==join.pc||
         next.opcode!==Opcode.GETTABLEKS||next.a!==move.a||next.b!==move.a||key(p.raw,next.constantIndex)!==matched.follow||
         back.opcode!==Opcode.JUMPBACK||back.jumpTarget!==nil.pc||
         no.opcode!==Opcode.LOADB||no.a!==yes.a||no.b!==0||no.c!==0||
         p.ops.some(o=>o.jumpTarget!==undefined&&(o.pc<move.pc||o.pc>no.pc)&&o.jumpTarget>=nil.pc&&o.jumpTarget<=no.pc)){
        list.push(init);continue;
      }
      const lines=[nil,field,eq,yes,next,back,no].map(o=>lineAt(p.raw,o.pc)??0);
      const candidates=helpers.filter(h=>h.index<(owner??rootRows.get(init)??-1)&&h.proto.id!==p.raw.id&&h.lookup===matched.lookup&&h.follow===matched.follow&&
        h.lines.every((line,j)=>line===lines[j]));
      if(candidates.length!==1||rewriteRegisterCount(analyzeBindings(b).bindings,b)>100){list.push(init);continue;}
      const values:Expression[]=[{kind:"call",callee:ident(candidates[0]!.fn.name),args:[init.values[0]!,argument],open:false}];
      list.push(latched?{...store,values}:{...flag,values});
      i+=latched?3:2;changed++;edited=true;
    }
    return edited?{...b,statements:list}:b;
  });
  return changed?{ast:{...ast,body:result},requiresOptimization2:true}:unchanged;
}
