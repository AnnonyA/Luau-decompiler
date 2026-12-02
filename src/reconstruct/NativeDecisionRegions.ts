import {sealedNativeNumericRecords} from "./NativeSealedNumericRecords.js";
import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {mapStatementBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode,isFastCall} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule,type Prototype} from "../decode/Prototype.js";
import {rewriteRegisterCount} from "./RegisterBudget.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Ret=Extract<Statement,{kind:"return"}>;
type Ref=Map<Expression,LexicalBinding|null>;
type Decision =
  | {kind:"result";value:Expression}
  | {kind:"let";binding:LexicalBinding;value:Expression;next:Decision}
  | {kind:"test";test:Expression;yes:Decision;no:Decision};

const transparent=(e:Expression):Expression=>e.kind==="paren"?transparent(e.expression):e;
const noEnv=new Set(["getfenv","setfenv","debug","require","_G"]);
// Do not treat user arithmetic or ordering as pure. In addition to
// lexical operand identity, require its complete ordered native opcode
// sequence, including the exact typed constants and scalar concat width.
const mathOps=new Set([Opcode.ADD,Opcode.SUB,Opcode.MUL,Opcode.DIV,Opcode.MOD,Opcode.POW,Opcode.IDIV,
  Opcode.MINUS,Opcode.LENGTH,Opcode.CONCAT]);
const mathKOps=new Set([Opcode.ADDK,Opcode.SUBK,Opcode.MULK,Opcode.DIVK,Opcode.MODK,
  Opcode.POWK,Opcode.IDIVK,Opcode.SUBRK,Opcode.DIVRK]);
const binaryOps=new Set(["and","or","==","~=","<","<=",">",">=","+","-","*","/","%","^","//",".."]);
const compareOps=new Set([Opcode.JUMPIFLT,Opcode.JUMPIFLE,Opcode.JUMPIFNOTLT,Opcode.JUMPIFNOTLE,
  Opcode.JUMPIFEQ,Opcode.JUMPIFNOTEQ,Opcode.JUMPXEQKN,Opcode.JUMPXEQKS]);
const supported=new Set([Opcode.NOP,Opcode.GETUPVAL,Opcode.GETTABLEKS,Opcode.GETTABLE,
  Opcode.GETGLOBAL,Opcode.GETIMPORT,Opcode.NAMECALL,Opcode.CALL,Opcode.MOVE,
  Opcode.LOADNIL,Opcode.LOADB,Opcode.LOADK,Opcode.LOADKX,Opcode.LOADN,
  Opcode.JUMP,Opcode.JUMPIF,Opcode.JUMPIFNOT,Opcode.JUMPXEQKNIL,Opcode.JUMPXEQKB,Opcode.RETURN,
  ...mathOps,...mathKOps,...compareOps]);

/** An inlined decision may end in writes to a synthetic result cell, not
 * source return statements. Match the complete decision tree, including
 * every ordered lookup/call, local value, control alternative and leaf. */
export function recoverNativeDecisionRegions(ast:Chunk,module:BytecodeModule):{ast:Chunk;requiresOptimization2:boolean}{
  const none={ast,requiresOptimization2:false},entry=module.prototypes[module.mainProtoId];
  if(!entry||entry.instructions.length>20_000||entry.maxStackSize>95)return none;
  const originalEntry=normalizationSource(entry);
  if(!originalEntry.lineInfo)return none;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if([...noEnv].some(k=>globals.has(k))||rewriteRegisterCount(bindings.filter(b=>b.depth===0),ast.body)>108)return none;
  const byRead:Ref=new Map(),byDecl=new Map<Statement,LexicalBinding[]>();
  for(const b of bindings){
    for(const ref of [...b.reads,...b.writes])
      byRead.set(ref.node,byRead.has(ref.node)&&byRead.get(ref.node)!==b?null:b);
    const group=byDecl.get(b.declaration as Statement)??[];
    group.push(b);byDecl.set(b.declaration as Statement,group);
  }
  const witnessRecord=sealedNativeNumericRecords(ast,module,bindings);
  const byOwner=new WeakMap<Prototype,Map<number,Prototype["instructions"][number]>>();
  function site(p:Prototype,pc:number){
    if(!byOwner.has(p))byOwner.set(p,new Map(p.instructions.map(op=>[op.pc,op])));
    return byOwner.get(p)!.get(pc);
  }
  function child(fn:Fn):Prototype|undefined{
    if(fn.creationSite?.ownerProtoId!==entry!.id)return;
    const mapped=site(entry!,fn.creationSite.pc),op=mapped&&site(originalEntry,mapped.originalPc??mapped.pc);
    if(!op)return;
    const k=originalEntry.constants[op.d];
    const id=op.opcode===Opcode.NEWCLOSURE?originalEntry.childProtoIds[op.d]:
      op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:undefined;
    return module.prototypes[id??-1];
  }
  let fuel=45_000;
  const boolCompare=new Set(["==","~=","<","<=",">",">="]);
  function isBooleanValue(e:Expression,depth=0):boolean{
    if(depth>12||--fuel<0)return false;
    e=transparent(e);
    if(e.kind==="literal")return typeof e.value==="boolean";
    if(e.kind==="unary")return e.op==="not";
    if(e.kind!=="binary")return false;
    return boolCompare.has(e.op)||(e.op==="and"||e.op==="or")&&
      isBooleanValue(e.left,depth+1)&&isBooleanValue(e.right,depth+1);
  }
  function decision(body:Statement[],output?:LexicalBinding,versioned:ReadonlySet<LexicalBinding>=new Set()):Decision|undefined{
    let count=0;
    function branch(condition:Expression,yes:Decision,no:Decision,depth:number):Decision|undefined{
      if(--fuel<0||++count>120||depth>18)return;
      condition=transparent(condition);
      if(condition.kind==="unary"&&condition.op==="not")return branch(condition.argument,no,yes,depth+1);
      // Native equality branches use an opcode polarity, but == and ~=
      // have the same ordered operands and opposite truth destinations.
      // This is deliberately not applied to relational operators (NaN).
      if(condition.kind==="binary"&&condition.op==="~=")
        return branch({...condition,op:"=="},no,yes,depth+1);
      if(condition.kind==="binary"&&(condition.op==="and"||condition.op==="or")){
        const rhs=branch(condition.right,yes,no,depth+1);
        if(!rhs)return;
        return condition.op==="and"?branch(condition.left,rhs,no,depth+1):branch(condition.left,yes,rhs,depth+1);
      }
      return {kind:"test",test:condition,yes,no};
    }
    const leaf=(e:Expression,depth:number):Decision|undefined=>{
      if(--fuel<0||++count>96||depth>16)return;
      e=transparent(e);
      if(e.kind==="if-expr"){
        const a=leaf(e.consequent,depth+1),b=leaf(e.alternate,depth+1);
        if(!a||!b)return;
        let tail=b;
        for(const alt of [...e.branches].reverse()){
          const x=leaf(alt.value,depth+1);if(!x)return;
          const test=branch(alt.test,x,tail,depth+1);if(!test)return;
          tail=test;
        }
        return branch(e.test,a,tail,depth+1);
      }
      // A native boolean diamond may be printed either as path-specific
      // literal assignments or as one scalar comparison/boolean expression.
      // Non-boolean short circuit values (including nil) must not be coerced.
      if(e.kind!=="literal"&&isBooleanValue(e))
        return branch(e,{kind:"result",value:{kind:"literal",value:true}},
          {kind:"result",value:{kind:"literal",value:false}},depth+1);
      return {kind:"result",value:e};
    };
    function sequence(rows:Statement[],tail:Decision|undefined,depth:number):Decision|undefined{
      if(--fuel<0||++count>96||depth>16)return;
      if(!rows.length)return tail;
      const s=rows[0]!,rest=rows.slice(1);
      if(!output&&s.kind==="return"&&s.values.length===1)return leaf(s.values[0]!,depth+1);
      if(output&&s.kind==="assign"&&s.targets.length===1&&s.values.length===1&&byRead.get(s.targets[0]!)===output){
        if(tail||output.captured)return;
        if(!rest.length)return leaf(s.values[0]!,depth+1);
        // The inliner can materialize the private false/true fallthrough
        // before a conditional overwrite. Its value is not an extra effect
        // and no route may read the cell until the full region has exited.
        const v=transparent(s.values[0]!),guard=rest[0];
        if(rest.length!==1||guard?.kind!=="if"||v.kind!=="literal"||typeof v.value!=="boolean")return;
        const fallback:Decision={kind:"result",value:v};
        const arm=(items:Statement[])=>items.length?sequence(items,undefined,depth+1):fallback;
        const yes=arm(guard.consequent.statements);
        let no=guard.alternate?arm(guard.alternate.statements):fallback;
        if(!yes||!no)return;
        for(const other of [...guard.branches].reverse()){
          const alt=arm(other.body.statements);if(!alt)return;
          const nested=branch(other.test,alt,no,depth+1);if(!nested)return;no=nested;
        }
        return branch(guard.test,yes,no,depth+1);
      }
      if(s.kind==="local"&&s.names.length===1&&s.values.length===1){
        const binding=byDecl.get(s)?.[0],next=sequence(rest,tail,depth+1);
        if(!binding||binding.writes.length&&!versioned.has(binding)||binding.captured||!next)return;
        return {kind:"let",binding,value:s.values[0]!,next};
      }
      if(s.kind==="if"){
        // A missing alternate shares its continuation. An inline result
        // assignment cannot subsequently execute more of the region.
        const after=rest.length?sequence(rest,tail,depth+1):tail;
        if(rest.length&&!after)return;
        const yes=sequence(s.consequent.statements,after,depth+1);
        let no=s.alternate?sequence(s.alternate.statements,after,depth+1):after;
        if(!yes||!no)return;
        for(const arm of [...s.branches].reverse()){
          const then=sequence(arm.body.statements,after,depth+1);if(!then)return;
          const test=branch(arm.test,then,no,depth+1);if(!test)return;
          no=test;
        }
        return branch(s.test,yes,no,depth+1);
      }
    }
    return sequence(body,undefined,0);
  }
  interface Witness {nativeCalls:Set<number>;nativeComparisons:Set<number>;recordReads:Set<number>;recordComparisons:Map<number,string>;tests:number;results:number;args:Map<number,Expression>}
  function matchTree(a:Decision,b:Decision,left:Prototype,right:Prototype,w:Witness,
    formals:ReadonlyMap<LexicalBinding,number>):boolean{
    const bindings=new Map<LexicalBinding,LexicalBinding>();let nodes=0;
    const getCall=(p:Prototype,e:Extract<Expression,{kind:"call"|"method-call"}>)=>{
      if(e.evaluation?.ownerProtoId!==p.id)return;
      const orig=normalizationSource(p),op=site(p,e.evaluation.pc),raw=op&&site(orig,op.originalPc??op.pc);
      if(raw?.opcode!==Opcode.CALL)return;
      return {pc:raw.pc,a:raw.a,b:raw.b,c:raw.c,line:lineAt(orig,raw.pc)};
    };
    const expression=(x:Expression,y:Expression,depth:number):boolean=>{
      if(--fuel<0||++nodes>380||depth>18)return false;
      x=transparent(x);y=transparent(y);
      const next=(a:Expression,b:Expression)=>expression(a,b,depth+1);
      if(x.kind==="identifier"){
        const parameter=formals.get(byRead.get(x)!);
        if(parameter!==undefined){
          // Parameters are evaluated before the inlined body. Substitution
          // is safe only for values whose read cannot itself do work or
          // change between uses. A matching spelling alone is insufficient.
          const local=y.kind==="identifier"?byRead.get(y):undefined;
          if(y.kind!=="literal"&&(!local||local.writes.length))return false;
          const previous=w.args.get(parameter);
          if(previous)return previous.kind==="literal"&&y.kind==="literal"&&Object.is(previous.value,y.value)||
            previous.kind==="identifier"&&y.kind==="identifier"&&byRead.get(previous)===local;
          w.args.set(parameter,y);return true;
        }
      }
      if(x.kind==="identifier"&&y.kind==="identifier"){
        const a=byRead.get(x),b=byRead.get(y);
        return a&&b?(bindings.get(a)??a)===b&&!a.writes.length:!!(a===undefined&&b===undefined&&x.name===y.name&&globals.has(x.name)&&!globalWrites.has(x.name));
      }
      if(x.kind==="literal"&&y.kind==="literal")return Object.is(x.value,y.value);
      if(x.kind==="property"&&y.kind==="property")return x.name===y.name&&next(x.object,y.object);
      if(x.kind==="index"&&y.kind==="index")return next(x.table,y.table)&&next(x.key,y.key);
      if(x.kind==="unary"&&y.kind==="unary")return x.op===y.op&&next(x.argument,y.argument);
      if(x.kind==="binary"&&y.kind==="binary"){
        if(x.op!==y.op||!binaryOps.has(x.op)||!next(x.left,y.left))return false;
        const cx=x.nativeComparisonOrigin,cy=y.nativeComparisonOrigin;
        if(!next(x.right,y.right)){
          if(x.op!=="=="&&x.op!=="~="||x.right.kind!=="literal"||typeof x.right.value!=="number"||
             y.right.kind!=="property"||cx?.prototypeId!==left.id||cy?.prototypeId!==right.id)return false;
          const pa=site(left,cx.pc),pb=site(right,cy.pc),ra=normalizationSource(left),rb=normalizationSource(right);
          const a=pa&&site(ra,pa.originalPc??pa.pc),b=pb&&site(rb,pb.originalPc??pb.pc);
          const at=b?rb.instructions.indexOf(b):-1,read=rb.instructions[at-1],captured=rb.instructions[at-2];
          const ka=a&&ra.constants[a.constantIndex??-1],kb=read&&rb.constants[read.constantIndex??-1];
          const capture=rb.id===module.mainProtoId?undefined:
            captured?.opcode===Opcode.GETUPVAL&&read?.b===captured.a?captured.b:undefined;
          if(a?.opcode!==Opcode.JUMPXEQKN||ka?.kind!=="number"||!Object.is(ka.value,x.right.value)||
             !b||b.opcode!==((a.aux??0)>>>31?Opcode.JUMPIFNOTEQ:Opcode.JUMPIFEQ)||
             !lineAt(ra,a.pc)||lineAt(ra,a.pc)!==lineAt(rb,b.pc)||
             read?.opcode!==Opcode.GETTABLEKS||read.a!==b.uses[1]||read.a===b.a||
             rb.id!==module.mainProtoId&&capture===undefined||kb?.kind!=="string"||kb.value!==y.right.name||
             !witnessRecord(y.right,rb,read.pc,capture,read.b,x.right.value))return false;
          const sign=effect(a,ra),previous=w.recordComparisons.get(b.pc);
          if(!sign||sign==="invalid"||previous!==undefined&&previous!==sign)return false;
          w.recordReads.add(read.pc);w.recordComparisons.set(b.pc,sign);w.nativeComparisons.add(b.pc);return true;
        }
        if(cx?.prototypeId===left.id&&cy?.prototypeId===right.id){
          const pa=site(left,cx.pc),pb=site(right,cy.pc);
          const ra=normalizationSource(left),rb=normalizationSource(right);
          const i=pa&&site(ra,pa.originalPc??pa.pc),j=pb&&site(rb,pb.originalPc??pb.pc);
          if(i&&j&&compareOps.has(i.opcode)&&i.opcode===j.opcode&&
             !!lineAt(ra,i.pc)&&lineAt(ra,i.pc)===lineAt(rb,j.pc))w.nativeComparisons.add(j.pc);
        }
        return true;
      }
      if(x.kind==="method-call"&&y.kind==="method-call"||x.kind==="call"&&y.kind==="call"){
        if(x.open!==y.open||x.args.length!==y.args.length)return false;
        const a=getCall(left,x),b=getCall(right,y);
        if(!a?.line||!b||a.line!==b.line||a.b!==b.b||a.c!==b.c)return false;
        if(x.kind==="method-call"&&y.kind==="method-call"){
          if(x.name!==y.name||!next(x.object,y.object))return false;
        }else if(x.kind!=="call"||y.kind!=="call"||x.preserveBoundary||y.preserveBoundary||!next(x.callee,y.callee))return false;
        if(!x.args.every((arg,i)=>next(arg,y.args[i]!)))return false;
        w.nativeCalls.add(b.pc);return true;
      }
      return false;
    };
    const tree=(x:Decision,y:Decision,depth:number):boolean=>{
      if(--fuel<0||++nodes>380||depth>18||x.kind!==y.kind)return false;
      if(x.kind==="result"&&y.kind==="result"){
        w.results++;return expression(x.value,y.value,0);
      }
      if(x.kind==="test"&&y.kind==="test"){
        w.tests++;return expression(x.test,y.test,0)&&tree(x.yes,y.yes,depth+1)&&tree(x.no,y.no,depth+1);
      }
      if(x.kind==="let"&&y.kind==="let"&&expression(x.value,y.value,0)){
        bindings.set(x.binding,y.binding);
        const ok=tree(x.next,y.next,depth+1);
        bindings.delete(x.binding);return ok;
      }
      return false;
    };
    return tree(a,b,0);
  }
  function effect(op:Prototype["instructions"][number],p:Prototype):string|undefined{
    if(op.opcode===Opcode.CONCAT)return "concat:"+(op.c-op.b+1);
    if(mathOps.has(op.opcode))return "arithmetic:"+op.opcode;
    const typedConstant=(index:number)=>{
      const value=p.constants[index];
      if(value?.kind==="number")return "numeric:"+(
        Object.is(value.value,-0)?"-0":Number.isNaN(value.value)?"NaN":String(value.value));
      if(value?.kind==="string")return "string:"+JSON.stringify(value.value);
    };
    if(mathKOps.has(op.opcode)){
      const k=typedConstant(op.constantIndex??-1);
      return k===undefined?"invalid":"arithmetic:"+op.opcode+":"+k;
    }
    if(compareOps.has(op.opcode)){
      if(op.opcode!==Opcode.JUMPXEQKN&&op.opcode!==Opcode.JUMPXEQKS)return "compare:"+op.opcode;
      const k=typedConstant(op.constantIndex??-1);
      return k===undefined?"invalid":"compare:"+op.opcode+":"+k+":"+(op.aux===undefined?"?":op.aux>>>31);
    }
    if(op.opcode===Opcode.CALL)return "call:"+op.b+":"+op.c;
    if(op.opcode===Opcode.GETTABLE)return "lookup:dynamic";
    if(isFastCall(op.opcode))return "fast:"+op.a;
    if([Opcode.GETIMPORT,Opcode.GETGLOBAL,Opcode.GETTABLEKS,Opcode.NAMECALL].includes(op.opcode)){
      const c=p.constants[op.constantIndex??-1];
      if(c?.kind==="import"||c?.kind==="string")return op.opcode+":"+JSON.stringify(c.kind==="import"?c.path:c.value);
      return "invalid";
    }
  }
  type Helper={fn:Fn;proto:Prototype;tree:Decision;index:number;formals:Map<LexicalBinding,number>};
  const helpers:Helper[]=[];
  for(const [index,s] of ast.body.statements.entries()){
    if(s.kind!=="function-decl"||!s.local||s.params.length>4||s.isVararg||
       bindings.filter(b=>b.name===s.name).length!==1)continue;
    const locals=byDecl.get(s)??[],lexical=locals.find(b=>b.scope===ast.body),p=child(s);
    if(!lexical||lexical.writes.length||!p||p.isVararg||p.numParams!==s.params.length||p.maxStackSize>18)continue;
    const formals=new Map(locals.filter(b=>b.scope===s.body&&b.declarationIndex!==undefined).map(b=>[b,b.declarationIndex!]));
    if(formals.size!==s.params.length||[...formals.keys()].some(b=>b.writes.length||b.captured))continue;
    const raw=normalizationSource(p);
    if(!raw.lineInfo||raw.instructions.length>40||raw.instructions.some(op=>!supported.has(op.opcode)&&!isFastCall(op.opcode))||
       raw.instructions.some(op=>op.opcode===Opcode.RETURN&&op.b!==2||
         op.jumpTarget!==undefined&&!isFastCall(op.opcode)&&op.jumpTarget<=op.pc))continue;
    const tree=decision(s.body.statements);
    if(tree?.kind==="test"||tree?.kind==="let")helpers.push({fn:s,proto:p,tree,index,formals});
  }
  if(!helpers.length)return none;
  /** A sequence of consecutive copies can share every source line.
   * In that case line expansion alone crosses a neighboring copy. Center
   * the packet on its witnessed calls and ordered effects, then require
   * each physical early exit to jump to one common exclusive exit. */
  function repeatedPacket(helper:Helper,raw:Prototype,w:Witness,first:number,last:number):boolean{
    const anchors=w.nativeCalls.size?w.nativeCalls:w.nativeComparisons;
    if(anchors.size<2&&w.recordComparisons.size<2||anchors.size>8)return false;
    const original=normalizationSource(helper.proto),returnCount=original.instructions.filter(op=>op.opcode===Opcode.RETURN).length;
    if(returnCount<3||original.instructions.at(-1)?.opcode!==Opcode.RETURN||
       original.instructions.some(op=>op.opcode===Opcode.JUMP))return false;
    const effects=original.instructions.map(op=>effect(op,original)).filter(v=>v!==undefined);
    const rank=effects.findIndex(x=>x.startsWith(w.nativeCalls.size?"call:":"compare:"));
    const ins=raw.instructions,at=Math.max(0,first-65);
    const window=ins.slice(at,last+66).flatMap((op,i)=>{
      const sig=w.recordReads.has(op.pc)?undefined:w.recordComparisons.get(op.pc)??effect(op,raw);
      return sig===undefined?[]:[{op,i:i+at,sig}];
    });
    const head=window.findIndex(r=>r.i===first),lo=head-rank;
    if(rank<0||head<0||lo<0||lo+effects.length>window.length||
       !effects.every((v,i)=>v!=="invalid"&&v===window[lo+i]?.sig))return false;
    const start=window[lo]!.i,observed=window[lo+effects.length-1]!.i;
    if(start>first||observed<last||observed-start>65||
       ins.slice(start,observed+1).some(op=>op.opcode===Opcode.CALL&&!w.nativeCalls.has(op.pc)))return false;
    const exits=new Map<number,number>();
    for(const op of ins.slice(start,observed+1))if(op.opcode===Opcode.JUMP&&op.jumpTarget!==undefined&&op.jumpTarget>ins[observed]!.pc)
      exits.set(op.jumpTarget,(exits.get(op.jumpTarget)??0)+1);
    if(exits.size!==1)return false;
    const [ep,n]=[...exits][0]!;
    // The last successful branch may need its own following JUMP, after
    // the last effect. Require the terminal leaf to materialize the same
    // scalar result register and the intervening packet to remain closed.
    const end=ins.findIndex((op,i)=>i>observed&&i<=start+65&&op.pc===ep);
    if(end<0||n<returnCount-2)return false;
    const packet=ins.slice(start,end),terminal=packet.at(-1),nativeTerminal=original.instructions.at(-2);
    const scalar=new Set([Opcode.LOADK,Opcode.LOADKX,Opcode.LOADNIL,Opcode.LOADN,Opcode.LOADB]);
    if(!terminal||!nativeTerminal||!scalar.has(terminal.opcode)||terminal.opcode!==nativeTerminal.opcode||
       packet.filter(op=>op.opcode===Opcode.JUMP&&op.jumpTarget===ep).length!==returnCount-1)return false;
    const result=terminal.defs[0],returns=original.instructions.flatMap((op,i)=>op.opcode===Opcode.RETURN?[original.instructions[i-1]]:[]);
    const copies=packet.flatMap((op,i)=>op.opcode===Opcode.JUMP&&op.jumpTarget===ep?[packet[i-1]]:[]);
    if(result===undefined||returns.length!==returnCount||copies.some((producer,i)=>
       !producer||producer.defs.length!==1||producer.defs[0]!==result||producer.opcode!==returns[i]?.opcode))return false;
    const lines=new Set(original.instructions.map(op=>lineAt(original,op.pc)));
    if(packet.some(op=>!lines.has(lineAt(raw,op.pc))||!supported.has(op.opcode)&&!isFastCall(op.opcode)||
       op.opcode===Opcode.RETURN||op.opcode===Opcode.CALL&&!w.nativeCalls.has(op.pc)||
       op.jumpTarget!==undefined&&!isFastCall(op.opcode)&&(op.jumpTarget<=op.pc||op.jumpTarget>ep)))return false;
    if(ins.some((op,i)=>op.jumpTarget!==undefined&&(i<start||i>=end)&&
       op.jumpTarget>packet[0]!.pc&&op.jumpTarget<ep))return false;
    const complete=packet.map(op=>w.recordReads.has(op.pc)?undefined:w.recordComparisons.get(op.pc)??effect(op,raw)).filter(v=>v!==undefined);
    return complete.length===effects.length&&effects.every((v,i)=>v===complete[i]);
  }
  function tailPacket(helper:Helper,p:Prototype,raw:Prototype,w:Witness,first:number,yes:Ret,no:Ret):boolean{
    if(w.nativeCalls.size!==2||w.tests!==1)return false;
    const source=normalizationSource(helper.proto),a=source.instructions,ops=raw.instructions;
    const firstCall=a.findIndex(op=>op.opcode===Opcode.CALL),start=first-firstCall;
    const exitCount=yes.values.length;
    if(firstCall<0||start<0||exitCount<2||exitCount>4||no.values.length!==exitCount||
       a.at(-1)?.opcode!==Opcode.RETURN||a.at(-2)?.opcode!==Opcode.RETURN||a.at(-1)!.b!==2||a.at(-2)!.b!==2)return false;
    const count=a.length-2,gate=a[count-1]!,tail=ops.slice(start+count,start+count+4),home=ops[start]!.pc;
    const [left,y,right,n]=tail;
    if(!left||!y||!right||!n||!compareOps.has(gate.opcode)||gate.jumpTarget!==a.at(-1)!.pc||
       ops[start+count-1]?.jumpTarget!==right.pc||left.opcode!==Opcode.MOVE||right.opcode!==Opcode.MOVE||
       y.opcode!==Opcode.RETURN||n.opcode!==Opcode.RETURN||y.b!==exitCount+1||n.b!==y.b||y.a!==n.a||
       left.a!==y.a+exitCount-1||right.a!==left.a||yes.nativeFixedExit?.prototypeId!==p.id||no.nativeFixedExit?.prototypeId!==p.id||
       yes.nativeFixedExit.pc!==y.pc||no.nativeFixedExit.pc!==n.pc||yes.nativeFixedExit.register!==y.a||no.nativeFixedExit.register!==y.a)return false;
    const sourceSites=new Map(a.map((op,j)=>[op.pc,j]));
    for(let j=0;j<count;j++){
      const x=a[j]!,z=ops[start+j]!;
      if(x.opcode!==z.opcode||lineAt(source,x.pc)!==lineAt(raw,z.pc)||
         effect(x,source)!==effect(z,raw)||x.opcode===Opcode.CALL&&!w.nativeCalls.has(z.pc))return false;
      if(j<count-1&&x.jumpTarget!==undefined){
        const to=sourceSites.get(x.jumpTarget);
        if(to===undefined||to>=count||z.jumpTarget!==ops[start+to]!.pc)return false;
      }
    }
    if(ops.some(op=>(op.pc<home||op.pc>n.pc)&&op.jumpTarget!==undefined&&op.jumpTarget>home&&op.jumpTarget<=n.pc))return false;
    return true;
  }
  function certify(helper:Helper,actual:Decision,p:Prototype,raw:Prototype,
    blocked:ReadonlySet<object>,excluded:Statement|undefined,pureOnly:boolean,tail?:[Ret,Ret]):Expression[]|undefined{
  const w:Witness={nativeCalls:new Set(),nativeComparisons:new Set(),recordReads:new Set(),recordComparisons:new Map(),tests:0,results:0,args:new Map()};
  if(!matchTree(helper.tree,actual,helper.proto,p,w,helper.formals)||w.tests<1||w.results<2||
     w.args.size!==helper.formals.size||pureOnly&&w.nativeCalls.size&&!w.recordComparisons.size)return;
  const orig=normalizationSource(helper.proto);
  if((w.tests<2||w.results<3)&&(w.tests!==1||w.results!==2||w.nativeCalls.size!==2||
     orig.instructions.filter(op=>op.opcode===Opcode.RETURN).length!==2||
     orig.instructions.filter(op=>op.opcode===Opcode.CALL).length!==2||
     orig.instructions.filter(op=>compareOps.has(op.opcode)).length!==1))return;
  const lines=new Set(orig.instructions.map(op=>lineAt(orig,op.pc)));
  const anchors=w.nativeCalls.size?w.nativeCalls:w.nativeComparisons;
  if(!w.nativeCalls.size&&(anchors.size<2||orig.numUpvalues!==0||
     orig.instructions.some(op=>op.opcode===Opcode.CALL||isFastCall(op.opcode)||
       op.opcode===Opcode.GETUPVAL||op.opcode===Opcode.GETIMPORT||op.opcode===Opcode.GETGLOBAL)))return;
  const relevant=raw.instructions.map((op,i)=>({op,i})).filter(row=>anchors.has(row.op.pc));
  if(relevant.length!==anchors.size)return;
  let first=relevant[0]!.i,last=relevant.at(-1)!.i;
  const belongs=(i:number)=>{
    const op=raw.instructions[i];
    return !!op&&lines.has(lineAt(raw,op.pc))&&op.opcode!==Opcode.RETURN;
  };
  while(first>0&&last-first<65&&belongs(first-1))first--;
  while(last+1<raw.instructions.length&&last-first<65&&belongs(last+1))last++;
  const packet=raw.instructions.slice(first,last+1),end=packet.at(-1)!.pc+packet.at(-1)!.width;
  const physical=packet.length<=65&&!packet.some((op,index)=>!belongs(first+index)||
    !supported.has(op.opcode)&&!isFastCall(op.opcode)||
    op.opcode===Opcode.CALL&&!w.nativeCalls.has(op.pc)||
    op.jumpTarget!==undefined&&!isFastCall(op.opcode)&&(op.jumpTarget<=op.pc||op.jumpTarget>end))&&
    !raw.instructions.some((op,i)=>op.jumpTarget!==undefined&&(i<first||i>last)&&
     op.jumpTarget>packet[0]!.pc&&op.jumpTarget<=packet.at(-1)!.pc);
  const a=orig.instructions.map(op=>effect(op,orig)).filter(Boolean),y=packet.map(op=>w.recordReads.has(op.pc)?undefined:w.recordComparisons.get(op.pc)??effect(op,raw)).filter(Boolean);
  const legacy=physical&&a.length===y.length&&a.every((op,i)=>op!=="invalid"&&op===y[i]);
  if(tail?!tailPacket(helper,p,raw,w,relevant[0]!.i,...tail):
    !legacy&&!repeatedPacket(helper,raw,w,relevant[0]!.i,relevant.at(-1)!.i))return;
  const args=Array.from({length:helper.formals.size},(_,i)=>w.args.get(i)!);
  if(args.some(arg=>{
    if(arg.kind==="literal")return false;
    const declaration=byRead.get(arg)?.declaration;
    return !declaration||declaration===excluded||blocked.has(declaration);
  }))return;

    return args;
  }
  let changed=0;
  function recoverBody(before:Statement[],p:Prototype,helperLimit:(at:number)=>number,pureOnly=false):Statement[]{
    const raw=normalizationSource(p);
    if(!raw.lineInfo)return before;
    const after:Statement[]=[];
    let edited=false;
    const top=new Map(before.map((node,index)=>[node,index]));
    let owners:Map<object,number>|undefined;
    const indexOwners=()=>{
    const owner=new Map<object,number>();
    let budget=60_000;
    for(const [index,node] of before.entries()){
      const queue:unknown[]=[node],seen=new Set<object>();
      while(queue.length){
        const x=queue.pop();if(!x||typeof x!=="object"||seen.has(x))continue;
        if(--budget<0)return new Map<object,number>();
        seen.add(x);owner.set(x,owner.has(x)&&owner.get(x)!==index?-1:index);queue.push(...Object.values(x));
      }
    }
    return owner;
    };
    // A later physical use can occupy the same emitted name after this
    // initializer is dead. Keep its lexical slot but move the current
    // version into the reconstructed call only if the subsequent owner
    // overwrites along every path before exposing a read of the cell.
    function disposableVersion(binding:LexicalBinding,regionEnd:number,nodes:ReadonlySet<object>):boolean{
      if(!binding.writes.length)return true;
      const owner=owners??=indexOwners();
      if(binding.captured||binding.writes.some(w=>w.declarationRoot||(owner.get(w.node)??-1)<=regionEnd))return false;
      const first=Math.min(...binding.writes.map(w=>owner.get(w.node)!));
      if(binding.reads.some(r=>!nodes.has(r.node)&&(owner.get(r.node)??-1)<=first))return false;
      const overwritten=(rows:Statement[],depth=0):boolean=>{
        if(depth>9||--fuel<0)return false;
        for(const row of rows){
          if(row.kind==="assign"&&row.targets.length===1&&row.targets[0]?.kind==="identifier"&&
             byRead.get(row.targets[0])===binding)return true;
          if(row.kind==="if"&&row.alternate&&overwritten(row.consequent.statements,depth+1)&&
             row.branches.every(b=>overwritten(b.body.statements,depth+1))&&overwritten(row.alternate.statements,depth+1))return true;
          if(row.kind==="return"||row.kind==="continue"||row.kind==="break"||row.kind==="if"||
             row.kind==="while"||row.kind==="repeat"||row.kind==="numeric-for"||row.kind==="generic-for"||row.kind==="do")return false;
        }
        return false;
      };
      return overwritten([before[first]!]);
    }
    /** A preceding result can reuse an already declared cell. Keep
     * that declaration and assign only after the entire proved decision.
     * No target reads, other writes or implicit captures enter the packet. */
    function reused(root:Extract<Statement,{kind:"if"}>,at:number):boolean{
      if(changed>=16)return false;
      const nodes=new Set<object>(),targets=new Set<LexicalBinding>();
      const include=(items:unknown[])=>{
        while(items.length){
          const node=items.pop();
          if(!node||typeof node!=="object"||nodes.has(node))continue;
          nodes.add(node);
          const statement=node as Statement;
          if(statement.kind==="assign"&&statement.targets.length===1){
            const b=byRead.get(statement.targets[0]!);if(b)targets.add(b);
          }
          for(const value of Object.values(node))items.push(value);
        }
      };
      include([root]);
      if(targets.size!==1)return false;
      const dest=[...targets][0]!,decl=dest.declaration as Statement,owner=top.get(decl);
      if(dest.captured||owner===undefined||owner>=at||dest.reads.some(ref=>nodes.has(ref.node)))return false;
      const blank=owner===at-1&&after.at(-1)===decl&&decl.kind==="local"&&decl.names.length===1&&
        !decl.values.length?decl:undefined, gap=blank?1:0;
      const stage:Statement[]=[],versions=new Set<LexicalBinding>(),keep:Statement[]=[],
        plans:Array<{helper:Helper;args:Expression[];prefix:number;keep:Statement[]}>=[];
      for(let prefix=0;prefix<=3;prefix++){
        if(dest.reads.some(ref=>nodes.has(ref.node)))break;
        const actual=decision([...stage,root],dest,versions);
        if(actual)for(const helper of helpers){
          if(helper.index>=helperLimit(at-prefix-gap)||helper.proto.id===p.id)continue;
          const args=certify(helper,actual,p,raw,nodes,decl,pureOnly);
          if(args)plans.push({helper,args,prefix,keep:[...keep]});
        }
        const previous=before[at-prefix-gap-1];
        if(previous?.kind!=="local"||after[after.length-prefix-gap-1]!==previous||
           previous.names.length!==1||previous.values.length!==1)break;
        const b=byDecl.get(previous)?.[0];
        if(!b||b===dest||b.captured||!b.reads.some(r=>nodes.has(r.node))||
           !disposableVersion(b,at,nodes)||!b.writes.length&&b.reads.some(ref=>!nodes.has(ref.node)))break;
        if(b.writes.length){versions.add(b);keep.unshift({...previous,values:[],types:undefined});}
        stage.unshift(previous);include([previous]);
      }
      if(plans.length!==1)return false;
      const plan=plans[0]!,target=dest.writes.find(ref=>nodes.has(ref.node));
      if(!target||target.declarationRoot)return false;
      // The original assignment and all same-name path-local declarations
      // vanish together. The remaining target resolves in this owner block.
      after.length-=plan.prefix+gap;
      after.push(...plan.keep);
      const values:Expression[]=[{kind:"call",callee:ident(plan.helper.fn.name),args:plan.args,open:false,nativeRestoredDecision:true}];
      after.push(blank?{...blank,values}:{kind:"assign",targets:[ident(dest.name)],values});
      changed++;edited=true;
      return true;
    }
    for(let at=0;at<before.length;at++){
      const s=before[at]!,arm=before[at+1];
      if(s.kind!=="local"||s.names.length!==1||s.values.length!==0||arm?.kind!=="if"){
        if(s.kind==="if"&&reused(s,at))continue;
        if(s.kind==="if"&&changed<16&&!s.branches.length&&!s.alternate&&s.consequent.statements.length===1){
          const yes=s.consequent.statements[0],no=before[at+1];
          if(yes?.kind==="return"&&no?.kind==="return"&&yes.values.length>=2&&yes.values.length===no.values.length&&
             yes.values.slice(0,-1).every((v,i)=>{
               const w=no.values[i]!;
               if(v.kind==="literal")return w.kind==="literal"&&Object.is(v.value,w.value);
               const cell=v.kind==="identifier"?byRead.get(v):undefined;
               return !!cell&&!cell.captured&&w.kind==="identifier"&&byRead.get(w)===cell;
             })){
            const folded:Expression={kind:"if-expr",test:s.test,consequent:yes.values.at(-1)!,alternate:no.values.at(-1)!,branches:[]};
            const selected=decision([{kind:"return",values:[folded]}]);
            if(selected){
              const plans=helpers.flatMap(h=>{
                if(h.index>=helperLimit(at)||h.proto.id===p.id)return [];
                const args=certify(h,selected,p,raw,new Set(),s,pureOnly,[yes,no]);
                return args?[{h,args}]:[];
              });
              if(plans.length===1){
                const {h,args}=plans[0]!;
                const call:Expression={kind:"call",callee:ident(h.fn.name),args,open:false,nativeRestoredDecision:true};
                after.push({...no,values:[...no.values.slice(0,-1),{kind:"paren",expression:call}],nativeFixedExit:undefined});
                at++;changed++;edited=true;continue;
              }
            }
          }
        }
        const scalar=(s.kind==="local"&&s.names.length===1||
          s.kind==="assign"&&s.targets.length===1&&s.targets[0]?.kind==="identifier")&&s.values.length===1?s.values[0]:undefined;
        if(changed<16&&scalar&&transparent(scalar).kind==="if-expr"){
          const region=decision([{kind:"return",values:[scalar]}]);
          if(region){
            const matches=helpers.flatMap(h=>{
              if(h.index>=helperLimit(at)||h.proto.id===p.id)return [];
              const args=certify(h,region,p,raw,new Set(),s,pureOnly);
              return args?[{h,args}]:[];
            });
            if(matches.length===1&&(s.kind==="local"||s.kind==="assign")){
              const {h,args}=matches[0]!;
              after.push({...s,values:[{kind:"call",callee:ident(h.fn.name),args,open:false,nativeRestoredDecision:true}]});
              changed++;edited=true;continue;
            }
          }
        }
        const sink=s.kind==="expression-stmt"?s.expression:
          (s.kind==="return"||s.kind==="local")&&s.values.length===1?s.values[0]:undefined;
        const callee=sink?.kind==="call"&&sink.callee.kind==="identifier"?byRead.get(sink.callee):undefined;
        const snapshot=!!callee&&!callee.writes.length;
        const unchangedCallee=pureOnly&&sink?.kind==="call"&&sink.callee.kind==="identifier"&&callee===undefined&&
          globals.has(sink.callee.name)&&!globalWrites.has(sink.callee.name);
        if(changed>=16||!snapshot&&!unchangedCallee||sink?.kind!=="call"||
           sink.evaluation?.ownerProtoId!==p.id){after.push(s);continue;}
        const candidates:Array<{i:number;prefix:number;helper:Helper;args:Expression[]}>=[];
        for(let i=0;i<sink.args.length;i++){
          const arg=sink.args[i]!;
          if(transparent(arg).kind!=="if-expr"||sink.open&&i===sink.args.length-1||
             !sink.args.slice(0,i).every(value=>{
               if(value.kind==="literal")return true;
               const b=value.kind==="identifier"?byRead.get(value):undefined;
               return !!b&&!b.captured&&!b.writes.length;
             }))continue;
          const nodes=new Set<object>(),structure:unknown[]=[arg],staged:Statement[]=[];
          const include=(items:unknown[])=>{
            while(items.length){
              const node=items.pop();
              if(!node||typeof node!=="object"||nodes.has(node))continue;
              nodes.add(node);
              for(const item of Object.values(node))items.push(item);
            }
          };
          include(structure);
          for(let extra=0;extra<=3;extra++){
            const actual=decision([...staged,{kind:"return",values:[arg]}]);
            if(actual)for(const helper of helpers){
              if(helper.index>=helperLimit(at-extra)||helper.proto.id===p.id)continue;
              const argv=certify(helper,actual,p,raw,nodes,s,pureOnly);
              if(argv)candidates.push({i,prefix:extra,helper,args:argv});
            }
            if(!snapshot)break;
            const previous=before[at-extra-1];
            if(previous?.kind!=="local"||after[after.length-extra-1]!==previous||
               previous.names.length!==1||previous.values.length!==1)break;
            const b=byDecl.get(previous)?.[0];
            if(!b||b.captured||b.writes.length||!b.reads.length||b.reads.some(ref=>!nodes.has(ref.node)))break;
            staged.unshift(previous);include([previous]);
          }
        }
        if(candidates.length===1){
          const plan=candidates[0]!,args=[...sink.args];
          const restored:Expression={kind:"call",callee:ident(plan.helper.fn.name),args:plan.args,open:false,nativeRestoredDecision:true};
          args[plan.i]=plan.i===args.length-1?{kind:"paren",expression:restored}:restored;
          const call:Expression={...sink,args};
          after.length-=plan.prefix;
          if(s.kind==="expression-stmt")after.push({...s,expression:call});
          else if(s.kind==="return"||s.kind==="local")after.push({...s,values:[call]});
          else throw Error("unexpected raw conditional consumer");
          changed++;edited=true;continue;
        }
        after.push(s);continue;
      }
      const b=byDecl.get(s)?.[0];
      if(!b||b.captured||!b.writes.length||!b.reads.length){after.push(s);continue;}
      const assigns=new Set<Statement>(),regionNodes=new Set<object>(),pending:unknown[]=[arm];
      while(pending.length){
        const node=pending.pop();
        if(!node||typeof node!=="object")continue;
        regionNodes.add(node);
        if((node as Statement).kind==="assign")assigns.add(node as Statement);
        for(const value of Object.values(node))pending.push(value);
      }
      if(b.writes.some(w=>!assigns.has(w.statement))||b.reads.some(r=>regionNodes.has(r.node))){after.push(s);continue;}
      // O2 can leave the first effectful let before the synthetic result
      // declaration. Give the matcher only adjacent, private statements
      // whose entire lifetime is inside the candidate region.
      const choices:Array<{tree:Decision;prefix:number;nodes:ReadonlySet<object>;keep:Statement[]}>=[];
      const staged:Statement[]=[],prefixNodes=new Set(regionNodes),versions=new Set<LexicalBinding>(),keep:Statement[]=[];
      for(let depth=0;depth<=3;depth++){
        const actual=decision([...staged,arm],b,versions);
        if(actual)choices.push({tree:actual,prefix:depth,nodes:new Set(prefixNodes),keep:[...keep]});
        const previous=before[at-depth-1];
        if(previous?.kind!=="local"||after[after.length-depth-1]!==previous||
           previous.names.length!==1||previous.values.length!==1)break;
        const lexical=byDecl.get(previous)?.[0];
        if(!lexical||lexical.captured||!lexical.reads.some(read=>prefixNodes.has(read.statement))||
           !disposableVersion(lexical,at+1,prefixNodes)||
           !lexical.writes.length&&lexical.reads.some(read=>!prefixNodes.has(read.statement)))break;
        if(lexical.writes.length){versions.add(lexical);keep.unshift({...previous,values:[],types:undefined});}
        staged.unshift(previous);prefixNodes.add(previous);
      }
      if(!choices.length){after.push(s);continue;}
      const plans:Array<{helper:Helper;args:Expression[];prefix:number;keep:Statement[]}>=[];
      for(const helper of helpers)for(const active of choices){
        if(helper.index>=helperLimit(at-active.prefix)||helper.proto.id===p.id)continue;
        const args=certify(helper,active.tree,p,raw,active.nodes,s,pureOnly);
        if(args)plans.push({helper,args,prefix:active.prefix,keep:active.keep});
      }
      if(plans.length!==1){after.push(s);continue;}
      const proved=plans[0]!;
      after.length-=proved.prefix;
      after.push(...proved.keep);
      const recovered:Expression={kind:"call",callee:ident(proved.helper.fn.name),args:proved.args,open:false,nativeRestoredDecision:true};
      const sink=before[at+2],top=sink?.kind==="expression-stmt"?sink.expression:
        (sink?.kind==="return"||sink?.kind==="local")&&sink.values.length===1?sink.values[0]:undefined;
      if(top?.kind==="call"&&top.callee.kind==="identifier"&&top.evaluation?.ownerProtoId===p.id&&
         b.reads.length===1&&b.reads[0]!.statement===sink){
        const callee=byRead.get(top.callee),wanted=top.args.indexOf(b.reads[0]!.node);
        // The callee must already be a snapshot. Only inert prefixes can
        // move ahead of the restored helper's property/method effects.
        if(callee&&!callee.writes.length&&wanted>=0&&top.args.slice(0,wanted).every(a=>{
          if(a.kind==="literal")return true;
          const owner=a.kind==="identifier"?byRead.get(a):undefined;
          return !!owner&&!owner.writes.length&&!owner.captured;
        })){
          const args=[...top.args];
          args[wanted]=wanted===args.length-1?{kind:"paren",expression:recovered}:recovered;
          const call:Expression={...top,args};
          if(sink?.kind==="expression-stmt")after.push({...sink,expression:call});
          else if(sink?.kind==="return"||sink?.kind==="local")after.push({...sink,values:[call]});
          else throw Error("unexpected resolved decision sink");
          at+=2;changed++;continue;
        }
      }
      after.push({...s,values:[recovered]});at++;changed++;
    }
    return !edited&&after.length===before.length?before:after;
  }
  // Search original top-level order before touching any function body.
  // Every helper is a unique, immutable local visible at this exact point.
  const mainRows=recoverBody(ast.body.statements,entry,at=>at);
  const originalPositions=new Map(ast.body.statements.map((s,index)=>[s,index]));
  function nested(s:Statement,p:Prototype,index:number,depth=0):Statement {
    if(s.kind==="function-decl"||depth>=8||changed>=16)return s;
    return mapStatementBlocks(s,body=>{
      const direct=recoverBody(body.statements,p,()=>index,true);
      const after=direct.map(inner=>nested(inner,p,index,depth+1));
      return after.length===body.statements.length&&after.every((row,i)=>row===body.statements[i])?
        body:{...body,statements:after};
    });
  }
  const rows=mainRows.map(fn=>{
    if(changed>=16)return fn;
    if(fn.kind!=="function-decl"){
      const at=originalPositions.get(fn);return at===undefined?fn:nested(fn,entry,at);
    }
    const at=originalPositions.get(fn),p=child(fn);
    if(at===undefined||!p)return fn;
    const raw=normalizationSource(p);
    if(raw.maxStackSize>65||raw.instructions.length>3000||
       rewriteRegisterCount(analyzeBindings(fn.body).bindings,fn.body)+fn.params.length>100)return fn;
    const direct=recoverBody(fn.body.statements,p,()=>at);
    const body=direct.map(row=>nested(row,p,at));
    return body.length===fn.body.statements.length&&body.every((row,i)=>row===fn.body.statements[i])?
      fn:{...fn,body:{...fn.body,statements:body}};
  });
  return changed?{ast:{...ast,body:{...ast.body,statements:rows}},requiresOptimization2:true}:none;
}
