import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,FunctionDeclaration,FunctionExpression,GenericForStatement,Statement,Block} from "../ast/Ast.js";
import {BuiltinFunction,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Fn=FunctionDeclaration|FunctionExpression;
const ordinal=/^(?:Bad )?(?:Argument|Parameter) #([1-9][0-9]?) \(([A-Za-z_][A-Za-z0-9_]{0,47})\)(?=\s)/i;
// Accept an exact, redundantly annotated signature, not a prose substring.
const usage=/^Usage: [A-Za-z_][A-Za-z_0-9]*:([A-Za-z_][A-Za-z_0-9]*)\(([A-Za-z_][A-Za-z_0-9]*(?:, [A-Za-z_][A-Za-z_0-9]*)*)\): '([A-Za-z_][A-Za-z_0-9]*)' - (number|string|boolean|function|table|thread|buffer|userdata) expected got '%s'\.$/;
const groupedUsage=/^Usage: [A-Za-z_][A-Za-z_0-9]*:([A-Za-z_][A-Za-z_0-9]*)\(([A-Za-z_][A-Za-z_0-9]*(?:, [A-Za-z_][A-Za-z_0-9]*)+)\): All arguments must be (number|string|boolean|function|table|thread|buffer|userdata)\.$/;
const optionalTableSubject=/^'([A-Za-z_][A-Za-z_0-9]{0,47})' - nil or table expected got '%s'\.$/;
const unknownFieldSubject=/^'([A-Za-z_][A-Za-z_0-9]{0,47})' - unsupported table key(?: in the [A-Za-z_][A-Za-z_0-9]{0,47})?: '%s'\.$/;
const lookupExample=/ (?:must|cannot) [^\n]{0,180}\. Use [A-Za-z_][A-Za-z_0-9]{0,31}:[A-Za-z_][A-Za-z_0-9]{0,31}\(\s*([a-z][A-Za-z_0-9]{0,31})\s*,/;
const unknownLookup=/^Unknown [a-z][a-z ]{2,48}: %s \(%s\)$/;
const directArgument=/^([A-Za-z_][A-Za-z_0-9]{0,47}) must be an? (number|string|boolean|function|table|thread|buffer|userdata)\.?$/;
function bare(x:Expression):Expression {
  while(x.kind==="paren")x=x.expression;
  return x;
}

/** A static diagnostic can retain an explicit formal label even at g1.
 * Require the written ordinal to match the formal actually checked by the
 * immediately used native type guard. Never rename from prose alone. */
export function recoverAssertedParameterLabels(ast:Chunk,nativeNames:ReadonlySet<string>,
  module:BytecodeModule,raw:BytecodeModule):Chunk {
  const functions=new Set<Fn>(), types=new Set<string>(), walk:unknown[]=[ast.body];
  const globalTable=new Set<object>(), allowedGlobalReads=new Map<object,Expression>(), targets=new Set<object>();
  let fuel=95_000,any=false;
  while(walk.length){
    if(fuel--===0)return ast;
    const n=walk.pop();if(!n||typeof n!=="object")continue;
    const e=n as Expression|Fn;
    if(e.kind==="identifier"&&e.name==="_G")globalTable.add(e);
    if(e.kind==="property"&&e.object.kind==="identifier"&&e.object.name==="_G"&&
      !["assert","type","typeof","error","_G"].includes(e.name))allowedGlobalReads.set(e.object,e);
    const q=n as {kind?:string,targets?:object[],target?:object};
    if(q.kind==="assign")for(const t of q.targets??[])targets.add(t);
    if(q.kind==="compound-assign"&&q.target)targets.add(q.target);
    if((e.kind==="function-decl"||e.kind==="function-expr")&&e.params.length)functions.add(e);
    if(e.kind==="literal"&&typeof e.value==="string"&&(ordinal.test(e.value)||usage.test(e.value)||groupedUsage.test(e.value)||directArgument.test(e.value)||optionalTableSubject.test(e.value)||lookupExample.test(e.value)||unknownLookup.test(e.value)))any=true;
    for(const [k,x] of Object.entries(n)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(x)?x:[x])if(typeof t==="string")
          for(const word of t.match(/[A-Za-z_]\w*/g)??[])types.add(word);
      }else walk.push(x);
    }
  }
  if(!any)return ast;
  const baseline=analyzeBindings(ast.body),owners=new Map<object,LexicalBinding|null>();
  if(["assert","type","typeof"].some(s=>baseline.globalWrites.has(s))||
    ["getfenv","setfenv"].some(s=>baseline.globals.has(s)))return ast;
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const before=owners.get(node);owners.set(node,before===undefined||before===b?b:null);
  }
  const prototypes=new Map<Fn,Prototype|undefined>();
  const nativeChild=(f:Fn)=>{
    if(prototypes.has(f))return prototypes.get(f);
    const site=f.creationSite, normalized=site&&module.prototypes[site.ownerProtoId],source=site&&raw.prototypes[site.ownerProtoId];
    const p=normalized?.instructions.find(i=>i.pc===site?.pc);
    const at=p&&source?.instructions.find(i=>i.pc===(p.originalPc??p.pc));
    const c=at?.opcode===Opcode.DUPCLOSURE?source?.constants[at.d]:undefined;
    const id=c?.kind==="closure"?c.protoId:at?.opcode===Opcode.NEWCLOSURE?source?.childProtoIds[at.d]:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    const checked=child?.numParams===f.params.length+Number(f.kind==="function-decl"&&f.name.includes(":"))&&child.isVararg===f.isVararg?child:undefined;
    prototypes.set(f,checked);return checked;
  };
  const nativeCall=(p:Prototype,pc:number)=>{
    const n=module.prototypes[p.id]?.instructions.find(i=>i.pc===pc);
    const at=p.instructions.findIndex(i=>i.pc===(n?.originalPc??n?.pc));
    const call=p.instructions[at];
    if(call?.opcode!==Opcode.CALL&&call?.opcode!==Opcode.CALLFB)return;
    return {call,at};
  };
  const typePacket=(p:Prototype,pc:number,formal:number,name:string):boolean=>{
    const proof=nativeCall(p,pc);
    if(!proof)return false;
    const {call,at}=proof,ins=p.instructions,fast=ins[at-3],copy=ins[at-2],callee=ins[at-1];
    const item=callee&&p.constants[callee.constantIndex??-1];
    const want=name==="type"?BuiltinFunction.TYPE:BuiltinFunction.TYPEOF;
    return call.b===2&&call.c===2&&fast?.opcode===Opcode.FASTCALL1&&fast.builtinId===want&&
      fast.b===formal&&fast.jumpTarget===call.pc+call.width&&
      copy?.opcode===Opcode.MOVE&&copy.a===call.a+1&&copy.b===formal&&callee?.opcode===Opcode.GETIMPORT&&
      callee.a===call.a&&item?.kind==="import"&&item.path.length===1&&item.path[0]===name;
  };
  const assertPacket=(p:Prototype,pc:number,text:string):boolean=>{
    const proof=nativeCall(p,pc);
    if(!proof)return false;
    const {call,at}=proof,ins=p.instructions,fast=ins[at-3],copy=ins[at-2],callee=ins[at-1];
    const item=callee&&p.constants[callee.constantIndex??-1],label=fast&&p.constants[fast.constantIndex??-1];
    return call.b===3&&call.c===1&&fast?.opcode===Opcode.FASTCALL2K&&fast.builtinId===BuiltinFunction.ASSERT&&
      fast.b===call.a+1&&fast.jumpTarget===call.pc+call.width&&label?.kind==="string"&&label.value===text&&
      copy?.opcode===Opcode.LOADK&&copy.a===call.a+2&&copy.constantIndex===fast.constantIndex&&
      callee?.opcode===Opcode.GETIMPORT&&callee.a===call.a&&item?.kind==="import"&&item.path.length===1&&item.path[0]==="assert";
  };
  // A single prose label needs independent structural corroboration. In
  // this protocol the same donor supplies dynamic fields and static fields,
  // then receives the lifecycle call with the receiver as its argument.
  const classExtensionReceiver=(fn:Fn,donor:LexicalBinding):boolean=>{
    const receiver=baseline.bindings.find(b=>b.declaration===fn&&b.scope===fn.body&&b.declarationIndex===0&&!b.writes.length);
    if(!receiver||receiver===donor)return false;
    const statements=fn.body.statements;
    const term=statements.at(-1);
    if(term?.kind!=="return"||term.values.length!==1||owners.get(bare(term.values[0]!))!==receiver)return false;
    const isProperty=(x:Expression,name:string,owner:LexicalBinding):boolean=>{
      const e=bare(x);
      if(e.kind==="property")return e.name===name&&owners.get(bare(e.object))===owner;
      return e.kind==="index"&&e.key.kind==="literal"&&e.key.value===name&&owners.get(bare(e.table))===owner;
    };
    const directPairs=(loop:GenericForStatement):Expression|undefined=>{
      const c=loop.iterators[0];
      if(loop.names.length!==2||loop.iterators.length!==1||c?.kind!=="call"||c.open||c.args.length!==1||
        c.callee.kind!=="identifier"||c.callee.name!=="pairs"||owners.has(c.callee)||baseline.globalWrites.has("pairs"))return;
      return bare(c.args[0]!);
    };
    const copy=(s:Statement|undefined,loop:GenericForStatement,statics:boolean):boolean=>{
      if(s?.kind!=="assign"||s.targets.length!==1||s.values.length!==1)return false;
      const target=bare(s.targets[0]!);
      if(target.kind!=="index"||
         !(statics?isProperty(target.table,"static",receiver):owners.get(bare(target.table))===receiver))return false;
      const key=owners.get(bare(target.key)),value=owners.get(bare(s.values[0]!));
      return key?.declaration===loop&&value?.declaration===loop&&key.declarationIndex===0&&value.declarationIndex===1;
    };
    let memberCopy=false,staticCopy=false,included=false;
    for(const s of statements){
      if(s.kind==="generic-for"){
        const e=directPairs(s);
        if(!e||s.body.statements.length!==1)continue;
        const first=s.body.statements[0]!;
        if(owners.get(e)===donor&&first.kind==="if"&&!first.alternate&&!first.branches.length&&first.consequent.statements.length===1){
          const test=bare(first.test),seen=new Set<string>();
          if(test.kind!=="binary"||test.op!=="and")continue;
          for(const side of [bare(test.left),bare(test.right)]){
            if(side.kind!=="binary"||side.op!=="~=")continue;
            const left=bare(side.left),right=bare(side.right);
            const key=owners.get(left)??owners.get(right),literal=owners.has(left)?right:left;
            if(key?.declaration===s&&key.declarationIndex===0&&literal.kind==="literal"&&typeof literal.value==="string")
              seen.add(literal.value);
          }
          memberCopy ||= seen.has("included")&&seen.has("static")&&copy(first.consequent.statements[0],s,false);
        }else if(e.kind==="binary"&&e.op==="or"&&isProperty(e.left,"static",donor)){
          const fallback=bare(e.right);
          staticCopy ||= fallback.kind==="table"&&!fallback.fields.length&&copy(first,s,true);
        }
      }else if(s.kind==="if"&&!s.branches.length&&!s.alternate&&s.consequent.statements.length===1){
        const guard=bare(s.test),first=s.consequent.statements[0]!;
        if(guard.kind!=="binary"||guard.op!=="=="||first.kind!=="expression-stmt")continue;
        const [l,r]=[bare(guard.left),bare(guard.right)],t=l.kind==="call"?l:r,lit=t===l?r:l;
        const c=bare(first.expression);
        included ||= lit.kind==="literal"&&lit.value==="function"&&t.kind==="call"&&!t.open&&t.args.length===1&&
          t.callee.kind==="identifier"&&t.callee.name==="type"&&!owners.has(t.callee)&&
          isProperty(t.args[0]!,"included",donor)&&c.kind==="method-call"&&c.name==="included"&&c.args.length===1&&
          owners.get(bare(c.object))===donor&&owners.get(bare(c.args[0]!))===receiver;
      }
    }
    return memberCopy&&staticCopy&&included;
  };
  const keep=new Map<LexicalBinding,{label:string,fn:Fn}|null>();
  const keepResult=new Map<LexicalBinding,string|null>();
  const consecutive=new Map<Fn,{i:number,label:string,parameter:LexicalBinding,tag:string,pc:number}[]>();
  for(const fn of functions)for(let i=0;i<fn.body.statements.length;i++){
    if(fn.kind==="function-decl"&&fn.name.includes(":"))continue;
    const st=fn.body.statements[i]!;
    if(st.kind!=="expression-stmt")continue;
    const call=bare(st.expression);
    if(call.kind!=="call"||call.open||call.args.length!==2||!call.evaluation||call.callee.kind!=="identifier")continue;
    if(call.callee.name!=="assert"||owners.has(call.callee)){
      const b=owners.get(call.callee), seed=b?.declaration;
      if(!b||b.scope!==fn.body||b.captured||b.writes.length||b.reads.length!==1||
         b.reads[0]?.node!==call.callee||seed?.kind!=="local"||fn.body.statements[i-2]!==seed||
         seed.definition?.debugName||seed.debugDeclaration||seed.names.length!==1||seed.values.length!==1)continue;
      const root=seed.values[0]!;
      if(root.kind!=="identifier"||root.name!=="assert"||owners.has(root))continue;
    }
    const msg=call.args[1]!;
    if(msg.kind!=="literal"||typeof msg.value!=="string")continue;
    const match=ordinal.exec(msg.value),direct=match?null:directArgument.exec(msg.value);
    if(!match&&!direct)continue;
    const label=(match?.[2]??direct?.[1])!;
    if(!isValidIdentifier(label)||types.has(label)||baseline.globals.has(label))continue;
    let guard=bare(call.args[0]!);
    if(guard.kind==="identifier"){
      const check=owners.get(guard),prev=fn.body.statements[i-1];
      if(!check||check.scope!==fn.body)continue;
      if(prev?.kind==="assign"&&prev.targets.length===1&&prev.values.length===1&&owners.get(prev.targets[0]!)===check)
        guard=bare(prev.values[0]!);
      else if(prev===check.declaration&&prev?.kind==="local"&&prev.names.length===1&&prev.values.length===1)
        guard=bare(prev.values[0]!);
      else continue;
    }
    if(guard.kind!=="binary"||guard.op!=="==")continue;
    const [lhs,rhs]=[bare(guard.left),bare(guard.right)];
    const inspect=lhs.kind==="call"?lhs:rhs, tag=inspect===lhs?rhs:lhs;
    if(tag.kind!=="literal"||typeof tag.value!=="string"||
      !["number","string","boolean","function","table","thread","buffer","userdata"].includes(tag.value)||
      inspect.kind!=="call"||inspect.open||inspect.args.length!==1||!inspect.evaluation||
      inspect.evaluation.ownerProtoId!==call.evaluation.ownerProtoId||inspect.evaluation.pc>=call.evaluation.pc||
      inspect.callee.kind!=="identifier"||!["type","typeof"].includes(inspect.callee.name)||owners.has(inspect.callee))continue;
    const param=owners.get(bare(inspect.args[0]!));
    if(!param||param.declaration!==fn||param.scope!==fn.body||param.declarationIndex===undefined||param.writes.length||
      types.has(param.name)||baseline.globals.has(param.name)||
      param.reads.some(r=>r.declarationRoot||owners.get(r.node)!==param))continue;
    const slot=param.declarationIndex, proto=nativeChild(fn);
    if(direct){
      if(proto?.id!==call.evaluation.ownerProtoId||tag.value!==direct[2]||fn.isVararg||
        !typePacket(proto,inspect.evaluation.pc,slot,inspect.callee.name)||!assertPacket(proto,call.evaluation.pc,msg.value))continue;
      if(tag.value==="table"&&i===0&&slot===1&&fn.params.length===2&&
        !proto.locals.some(l=>l.register===slot&&l.startPc===0&&l.endPc>0&&l.name!==label)&&
        classExtensionReceiver(fn,param)){
        if(param.name!==label){
          const old=keep.get(param);
          keep.set(param,old===undefined||old?.label===label?{label,fn}:null);
        }
        continue;
      }
      if(fn.params.length<3||fn.params.length>8)continue;
      const found=consecutive.get(fn)??[];
      found.push({i,label,parameter:param,tag:tag.value,pc:call.evaluation.pc});
      consecutive.set(fn,found);
      continue;
    }
    if(baseline.globals.has("_G")||Number(match![1])!==slot+1||!/^(?:[a-z]|arg|value|number|string)\d*$/.test(param.name)||param.name===label)continue;
    if(proto){
      const first=proto.instructions[0],entry=first?.opcode===Opcode.PREPVARARGS?first.pc+first.width:0;
      // The pinned VM's canonical modern variadic form opens authored
      // formal ranges after PREPVARARGS. A stale pre-entry range cannot
      // override a label linked to the actual checked formal.
      const exactEntry=raw.version>=14&&proto.isVararg&&first?.pc===0&&first.opcode===Opcode.PREPVARARGS;
      const active=proto.locals.filter(l=>l.register===slot&&(exactEntry?l.startPc===entry:l.startPc<=entry)&&entry<l.endPc);
      if(active.length>1||active.length===1&&active[0]!.name!==label)continue;
    }else if(nativeNames.has(param.name)||nativeNames.has(label))continue;
    const old=keep.get(param);
    keep.set(param,old===undefined||old?.label===label?{label,fn}:null);
  }
  // An isolated prose subject can name a concept rather than the formal.
  // Only use a full consecutive signature covering all slots in declaration
  // order, with each diagnostic testing its own unchanged actual formal.
  for(const [fn,rows] of consecutive){
    const p=nativeChild(fn);
    if(!p||rows.length!==fn.params.length||new Set(rows.map(x=>x.label)).size!==rows.length||
      !rows.every((x,i)=>x.parameter.declarationIndex===i&&x.tag===rows[0]!.tag&&
        (i===0||x.i-rows[i-1]!.i<=2&&x.pc>rows[i-1]!.pc)))continue;
    if(rows.some((x,i)=>p.locals.some(l=>l.register===i&&l.startPc===0&&l.endPc>0&&l.name!==x.label)))continue;
    for(const {label,parameter} of rows){
      if(parameter.name===label)continue;
      const old=keep.get(parameter);
      keep.set(parameter,old===undefined||old?.label===label?{label,fn}:null);
    }
  }
  const builtin=(e:Expression,name:string):boolean=>{
    if(e.kind!=="identifier")return false;
    const b=owners.get(e);
    if(b===undefined)return e.name===name;
    const d=b?.declaration;
    if(!b||b.writes.length||d?.kind!=="local"||d.names.length!==1||d.values.length!==1)return false;
    const root=d.values[0]!;
    return root.kind==="identifier"&&root.name===name&&!owners.has(root);
  };
  const untrustedUsageEnvironment=baseline.globalWrites.has("error")||baseline.globalWrites.has("_G")||
    [...globalTable].some(n=>!allowedGlobalReads.has(n)||targets.has(allowedGlobalReads.get(n)!));
  for(const fn of functions){
    if(untrustedUsageEnvironment||fn.kind!=="function-decl")continue;
    let method=fn.name.match(/^[A-Za-z_][A-Za-z_0-9]*[.:]([A-Za-z_][A-Za-z_0-9]*)$/)?.[1];
    const proto=nativeChild(fn);
    if(!proto||fn.isVararg)continue;
    const implicit=fn.name.includes(":");
    let publishedAlias=false;
    if(!method&&fn.local&&fn.creationSite){
      const binding=baseline.bindings.find(b=>b.declaration===fn&&b.declarationIndex===undefined);
      if(!binding||binding.writes.length||binding.reads.length!==1)continue;
      const use=binding.reads[0]!,stmt=use.statement;
      if(use.scope!==binding.scope||stmt.kind!=="assign"||stmt.targets.length!==1||stmt.values.length!==1||bare(stmt.values[0]!)!==use.node)continue;
      const dest=stmt.targets[0]!;
      const field=dest.kind==="property"?dest.name:dest.kind==="index"&&dest.key.kind==="literal"?dest.key.value:undefined;
      const receiver=dest.kind==="property"?dest.object:dest.kind==="index"?dest.table:undefined;
      if(typeof field!=="string"||!isValidIdentifier(field)||!receiver||!owners.get(receiver))continue;
      const site=fn.creationSite,p=module.prototypes[site.ownerProtoId];
      if(!p)continue;
      const i=p.instructions.findIndex(x=>x.pc===site.pc),c=p.instructions[i];
      const writes=p.instructions.slice(i+1+proto.numUpvalues,i+8+proto.numUpvalues);
      const n=writes.findIndex(x=>x.opcode===Opcode.SETTABLEKS&&x.a===c?.a);
      const put=writes[n],key=put&&p.constants[put.constantIndex??-1];
      if(!c||(c.opcode!==Opcode.NEWCLOSURE&&c.opcode!==Opcode.DUPCLOSURE)||n<0||
        key?.kind!=="string"||key.value!==field||writes.slice(0,n).some(x=>x.defs.includes(c.a)||x.jumpTarget!==undefined))continue;
      method=field;publishedAlias=true;
    }
    if(!method)continue;
    const nominate=(param:LexicalBinding,labels:readonly string[],label:string)=>{
      if(param.declaration!==fn||param.scope!==fn.body||param.declarationIndex===undefined||param.writes.length)return;
      const slot=param.declarationIndex+Number(implicit);
      if(labels.length+1!==proto.numParams||new Set(labels).size!==labels.length||slot===0||
        labels[slot-1]!==label||!isValidIdentifier(label)||label===param.name||types.has(label)||
        types.has(param.name)||baseline.globals.has(label)||baseline.globals.has(param.name)||
        proto.locals.some(l=>l.register===slot&&l.startPc===0&&l.endPc>0&&l.name!==label&&
          (!publishedAlias||isValidIdentifier(l.name)))||
        param.reads.some(r=>r.declarationRoot||owners.get(r.node)!==param))return;
      const old=keep.get(param);
      keep.set(param,old===undefined||old?.label===label?{label,fn}:null);
    };
    const typedFormal=(e:Expression,operation:"=="|"~=",tag:string):LexicalBinding|undefined=>{
      const g=bare(e);
      if(g.kind!=="binary"||g.op!==operation)return;
      const pair=[bare(g.left),bare(g.right)],test=pair.find(x=>x.kind==="call"),constant=pair.find(x=>x.kind==="literal");
      if(!test||test.open||test.args.length!==1||test.evaluation?.ownerProtoId!==proto.id||
        !builtin(test.callee,"type")||constant?.value!==tag)return;
      const p=owners.get(bare(test.args[0]!));
      return p?.declaration===fn&&p.scope===fn.body&&p.declarationIndex!==undefined&&!p.writes.length?p:undefined;
    };
    const throwLiteral=(st:typeof fn.body.statements[number]|undefined)=>{
      const e=st?.kind==="expression-stmt"?bare(st.expression):undefined;
      if(e?.kind!=="call"||e.open||e.args.length!==2||!builtin(e.callee,"error")||e.evaluation?.ownerProtoId!==proto.id)return;
      const [msg,lev]=e.args.map(bare);
      if(lev?.kind==="literal"&&lev.value===2&&msg?.kind==="literal"&&typeof msg.value==="string")return msg.value;
    };
    // A single multi-argument usage literal is not enough. Match the complete
    // ordered formal type-check tree and its identical error at both exits.
    const first=fn.body.statements[0];
    if(first?.kind==="if"&&!first.branches.length&&first.alternate?.statements.length===1&&first.consequent.statements.length===1){
      const tail=first.consequent.statements[0],message=throwLiteral(first.alternate.statements[0]);
      const match=message===undefined?null:groupedUsage.exec(message);
      if(match&&match[1]===method&&tail?.kind==="if"&&!tail.branches.length&&!tail.alternate&&
        tail.consequent.statements.length===1&&throwLiteral(tail.consequent.statements[0])===message){
        const labels=match[2]!.split(", "),guards:Expression[]=[],pending=[first.test];
        let budget=16;
        while(pending.length&&budget-->0){
          const e=bare(pending.pop()!);
          if(e.kind==="binary"&&e.op==="and")pending.push(e.right,e.left);
          else guards.push(e);
        }
        if(!pending.length&&labels.length===guards.length+1&&labels.length<=8){
          const ps=[...guards.map(e=>typedFormal(e,"==",match[3]!)),typedFormal(tail.test,"~=",match[3]!)];
          if(ps.every((p,i)=>p&&p.declarationIndex!+Number(implicit)===i+1))
            for(let i=0;i<labels.length;i++)nominate(ps[i]!,labels,labels[i]!);
        }
      }
    }
    // Native CFG recovery can express the same ordered checks as one
    // short-circuit OR and one shared error, instead of nested branches.
    if(first?.kind==="if"&&!first.branches.length&&!first.alternate&&first.consequent.statements.length===1){
      const message=throwLiteral(first.consequent.statements[0]);
      const match=message===undefined?null:groupedUsage.exec(message);
      if(match&&match[1]===method){
        const labels=match[2]!.split(", "),guards:Expression[]=[],pending=[first.test];
        let budget=16;
        while(pending.length&&budget-->0){
          const e=bare(pending.pop()!);
          if(e.kind==="binary"&&e.op==="or")pending.push(e.right,e.left);
          else guards.push(e);
        }
        if(!pending.length&&labels.length===guards.length&&labels.length<=8){
          const ps=guards.map(e=>typedFormal(e,"~=",match[3]!));
          if(ps.every((p,i)=>p&&p.declarationIndex!+Number(implicit)===i+1))
            for(let i=0;i<labels.length;i++)nominate(ps[i]!,labels,labels[i]!);
        }
      }
    }
    for(const st of fn.body.statements.slice(0,16)){
      if(st.kind!=="if"||st.branches.length||st.alternate)continue;
      const g=bare(st.test),body=st.consequent.statements;
      if(g.kind!=="binary"||g.op!=="~="||body.length>5)continue;
      const pair=[bare(g.left),bare(g.right)],test=pair.find(e=>e.kind==="call"),tag=pair.find(e=>e.kind==="literal");
      if(!test||test.open||test.args.length!==1||!test.evaluation||
        test.evaluation.ownerProtoId!==proto.id||!builtin(test.callee,"type")||typeof tag?.value!=="string")continue;
      const last=body.at(-1);
      const thrown=last?.kind==="expression-stmt"?bare(last.expression):undefined;
      if(thrown?.kind!=="call"||thrown.open||thrown.args.length!==2||!builtin(thrown.callee,"error")||
        thrown.evaluation?.ownerProtoId!==proto.id||thrown.evaluation.pc<=test.evaluation.pc)continue;
      const errorLevel=bare(thrown.args[1]!);
      if(errorLevel.kind!=="literal"||errorLevel.value!==2)continue;
      let formatted=bare(thrown.args[0]!);
      if(formatted.kind==="identifier"){
        const b=owners.get(formatted),decl=b?.declaration;
        if(!b||b.scope!==st.consequent||b.captured||b.writes.length||b.reads.length!==1||
          decl?.kind!=="local"||body[0]!==decl||decl.names.length!==1||decl.values.length!==1)continue;
        formatted=bare(decl.values[0]!);
      }
      let template:Expression,argument:Expression;
      if(formatted.kind==="method-call"&&formatted.name==="format"&&formatted.args.length===1){
        template=bare(formatted.object);argument=bare(formatted.args[0]!);
      }else if(publishedAlias&&formatted.kind==="call"&&formatted.args.length===2){
        const format=bare(formatted.callee),receiver=bare(formatted.args[0]!);
        if(format.kind!=="property"||format.name!=="format")continue;
        const object=bare(format.object);
        if(receiver.kind==="literal"&&typeof receiver.value==="string"&&object.kind==="literal"&&object.value===receiver.value){
          template=receiver;
        }else{
          const id=owners.get(receiver),d=id?.declaration;
          if(!id||owners.get(object)!==id||id.scope!==st.consequent||id.writes.length||id.reads.length!==2||
            d?.kind!=="local"||d.names.length!==1||d.values.length!==1||!body.includes(d))continue;
          template=bare(d.values[0]!);
        }
        argument=bare(formatted.args[1]!);
        if(argument.kind==="identifier"){
          const b=owners.get(argument),d=b?.declaration;
          if(!b||b.scope!==st.consequent||b.writes.length||b.reads.length!==1||d?.kind!=="local"||
            d.names.length!==1||d.values.length!==1||!body.includes(d))continue;
          argument=bare(d.values[0]!);
        }
      }else continue;
      if(formatted.evaluation?.ownerProtoId!==proto.id||formatted.evaluation.pc<=test.evaluation.pc||
        formatted.evaluation.pc>=thrown.evaluation.pc)continue;
      const pattern=template,arg=argument;
      if(pattern.kind!=="literal"||typeof pattern.value!=="string"||arg.kind!=="call"||arg.open||
        arg.args.length!==1||!builtin(arg.callee,"type")||arg.evaluation?.ownerProtoId!==proto.id||
        arg.evaluation.pc<=test.evaluation.pc||arg.evaluation.pc>=formatted.evaluation.pc)continue;
      const match=usage.exec(pattern.value),param=owners.get(bare(test.args[0]!));
      if(!match||match[1]!==method||match[4]!==tag.value||!param||
        owners.get(bare(arg.args[0]!))!==param)continue;
      nominate(param,match[2]!.split(", "),match[3]!);
    }
  }
  // A validator may not expose an ordinal at all. A quoted subject on
  // the false-result type rejection is not enough on its own: the matching
  // unknown-key rejection must be inside an iteration of the same table.
  const formattedFailure=(b:Block):{text:string,arg:Expression,proto:number}|undefined=>{
    const last=b.statements.at(-1);
    if(last?.kind!=="return"||last.values.length!==2)return;
    const ok=bare(last.values[0]!),detail=bare(last.values[1]!);
    if(ok.kind!=="literal"||ok.value!==false||detail.kind!=="method-call"||detail.name!=="format"||
      detail.args.length!==1||!detail.evaluation)return;
    const message=bare(detail.object);
    if(message.kind!=="literal"||typeof message.value!=="string")return;
    return {text:message.value,arg:bare(detail.args[0]!),proto:detail.evaluation.ownerProtoId};
  };
  for(const fn of functions){
    if(untrustedUsageEnvironment||fn.isVararg||(fn.kind==="function-decl"&&fn.name.includes(":")))continue;
    const p=nativeChild(fn);
    if(!p)continue;
    const scan=(block:Block,depth:number)=>{
      if(depth>6)return;
      for(let i=0;i<block.statements.length;i++){
        const s=block.statements[i]!;
        if(s.kind!=="if"||s.branches.length)continue;
        const rejected=formattedFailure(s.consequent);
        const match=rejected?.proto===p.id?optionalTableSubject.exec(rejected.text):null;
        if(match&&rejected&&!s.alternate){
          const guard=bare(s.test),observed=rejected.arg;
          if(guard.kind==="binary"&&guard.op==="and"&&observed.kind==="call"&&!observed.open&&
            observed.args.length===1&&observed.evaluation?.ownerProtoId===p.id&&builtin(bare(observed.callee),"type")){
            const subject=owners.get(bare(observed.args[0]!));
            const seen=new Set<string>();
            let partition:LexicalBinding|undefined;
            for(const arm of [bare(guard.left),bare(guard.right)]){
              if(arm.kind!=="binary"||arm.op!=="~=")continue;
              const [l,r]=[bare(arm.left),bare(arm.right)],literal=l.kind==="literal"?l:r,tag=literal===l?r:l;
              const b=owners.get(tag);
              if(!b||literal.kind!=="literal"||typeof literal.value!=="string"||(partition&&partition!==b))continue;
              partition=b;seen.add(literal.value);
            }
            const decl=partition?.declaration,initial=decl?.kind==="local"&&decl.values.length===1&&bare(decl.values[0]!);
            const label=match[1]!;
            if(subject?.declaration===fn&&subject.scope===fn.body&&subject.declarationIndex!==undefined&&!subject.writes.length&&
              seen.size===2&&seen.has("nil")&&seen.has("table")&&!partition?.writes.length&&
              decl===block.statements[i-1]&&initial&&initial.kind==="call"&&!initial.open&&
              initial.args.length===1&&initial.evaluation?.ownerProtoId===p.id&&builtin(bare(initial.callee),"type")&&
              owners.get(bare(initial.args[0]!))===subject&&isValidIdentifier(label)&&label!==subject.name&&
              !types.has(label)&&!types.has(subject.name)&&!baseline.globals.has(label)&&!baseline.globals.has(subject.name)&&
              !subject.reads.some(r=>r.declarationRoot||owners.get(r.node)!==subject)&&
              !p.locals.some(l=>l.register===subject.declarationIndex&&l.startPc===0&&l.endPc>0&&l.name!==label)){
              const corroborated=block.statements.slice(i+1,i+4).some(loop=>{
                if(loop.kind!=="generic-for"||loop.names.length!==2||loop.iterators.length!==1)return false;
                const iterator=bare(loop.iterators[0]!);
                if(iterator.kind!=="call"||iterator.open||iterator.args.length!==1||!builtin(bare(iterator.callee),"pairs")||
                  owners.get(bare(iterator.args[0]!))!==subject)return false;
                return loop.body.statements.some(check=>{
                  if(check.kind!=="if"||check.branches.length)return false;
                  const fail=formattedFailure(check.consequent);
                  if(!fail||fail.proto!==p.id||unknownFieldSubject.exec(fail.text)?.[1]!==label)return false;
                  const key=owners.get(fail.arg);
                  return key?.declaration===loop&&key.declarationIndex===0;
                });
              });
              if(corroborated){
                const old=keep.get(subject);
                keep.set(subject,old===undefined||old?.label===label?{label,fn}:null);
              }
            }
          }
        }
        scan(s.consequent,depth+1);
        if(s.alternate)scan(s.alternate,depth+1);
      }
    };
    scan(fn.body,0);
  }
  // A missing-member error can retain the key's name in a usage
  // example. Bind the example to the actual indexed parameter and its
  // conversion in the failure, not to the lookup receiver mentioned in prose.
  for(const fn of functions){
    if(untrustedUsageEnvironment||fn.isVararg||(fn.kind==="function-decl"&&fn.name.includes(":")))continue;
    const p=nativeChild(fn);
    if(!p)continue;
    for(let i=0;i+1<Math.min(5,fn.body.statements.length);i++){
      const def=fn.body.statements[i]!,guard=fn.body.statements[i+1]!;
      if(def.kind!=="local"||def.names.length!==1||def.values.length!==1||guard.kind!=="if"||
        guard.alternate||guard.branches.length||guard.consequent.statements.length!==1)continue;
      const query=bare(def.values[0]!),test=bare(guard.test),first=guard.consequent.statements[0]!;
      if(query.kind!=="index"||test.kind!=="unary"||test.op!=="not"||first.kind!=="expression-stmt")continue;
      const tested=owners.get(bare(test.argument));
      if(tested?.declaration!==def||tested.writes.length)continue;
      const field=bare(query.table);
      if(field.kind!=="property")continue;
      const receiver=owners.get(bare(field.object)),subject=owners.get(bare(query.key));
      if(!receiver||!subject||subject===receiver||subject.declaration!==fn||receiver.declaration!==fn||
        subject.scope!==fn.body||receiver.scope!==fn.body||subject.declarationIndex===undefined||
        receiver.declarationIndex===undefined||subject.writes.length)continue;
      const er=bare(first.expression);
      if(er.kind!=="call"||er.args.length!==1||er.evaluation?.ownerProtoId!==p.id||!builtin(bare(er.callee),"error"))continue;
      // A retained "getFooByKey" prototype can explicitly label the key,
      // but the corresponding collection, returned value and both formatted
      // operands must independently tie that label to the very same lookup.
      const format=bare(er.args[0]!);
      const method=/^get([A-Z][A-Za-z0-9]{2,24})By([A-Z][A-Za-z0-9]{1,18})$/.exec(p.debugName??"");
      const end=fn.body.statements[i+2];
      if(method&&i===0&&fn.params.length===2&&fn.body.statements.length===3&&
        receiver.declarationIndex===0&&subject.declarationIndex===1&&
        field.name===method[1]![0]!.toLowerCase()+method[1]!.slice(1)+"s"&&
        end?.kind==="return"&&end.values.length===1&&owners.get(bare(end.values[0]!))===tested&&
        format.kind==="method-call"&&format.name==="format"&&format.args.length===2&&
        format.evaluation?.ownerProtoId===p.id&&owners.get(bare(format.args[0]!))===subject){
        const msg=bare(format.object),inspect=bare(format.args[1]!);
        const output=nativeCall(p,format.evaluation.pc), sink=nativeCall(p,er.evaluation.pc);
        if(!output||!sink||output.call.pc>=sink.call.pc||
          (er.open?output.call.c!==0||sink.call.b!==0||output.call.a!==sink.call.a+1:
            output.call.c!==2||sink.call.b!==2||output.call.a!==sink.call.a+1))continue;
        const label=method[2]![0]!.toLowerCase()+method[2]!.slice(1);
        if(msg.kind==="literal"&&typeof msg.value==="string"&&unknownLookup.test(msg.value)&&
          inspect.kind==="call"&&!inspect.open&&inspect.args.length===1&&
          inspect.evaluation?.ownerProtoId===p.id&&builtin(bare(inspect.callee),"type")&&
          owners.get(bare(inspect.args[0]!))===subject&&isValidIdentifier(label)&&
          !types.has(label)&&!types.has(subject.name)&&!baseline.globals.has(label)&&!baseline.globals.has(subject.name)&&
          !subject.reads.some(r=>r.declarationRoot||owners.get(r.node)!==subject)&&
          !p.locals.some(l=>l.register===subject.declarationIndex&&l.startPc<=0&&l.endPc>0&&l.name!==label)){
          if(label!==subject.name){
            const old=keep.get(subject);
            keep.set(subject,old===undefined||old?.label===label?{label,fn}:null);
          }
          // "getFooByKey", the receiver's foos collection, the exact
          // indexed GETTABLE result and its unchanged final return also
          // jointly witness the noun for an otherwise synthetic result.
          const result=method[1]![0]!.toLowerCase()+method[1]!.slice(1);
          const defId=def.definition;
          const normalized=defId?.prototypeId===p.id?module.prototypes[p.id]?.instructions.find(i=>i.pc===defId.pc):undefined;
          const sites=defId?.prototypeId===p.id?p.instructions.filter(i=>
            (i.pc===defId.pc||i.pc===normalized?.originalPc)&&i.opcode===Opcode.GETTABLE&&
            i.a===defId.register&&i.c===subject.declarationIndex):[];
          const origin=sites.length===1?sites[0]:undefined;
          if(origin&&defId&&
            !defId.debugName&&!def.debugDeclaration&&tested.reads.length===2&&
            tested.reads.every(r=>!r.declarationRoot&&owners.get(r.node)===tested)&&
            (/^(?:result|value|entry)\d*$/.test(tested.name)||(tested.name.length>=4&&result.startsWith(tested.name)))&&
            isValidIdentifier(result)&&result!==tested.name&&!types.has(result)&&!types.has(tested.name)&&
            !baseline.globals.has(result)&&!baseline.globals.has(tested.name)&&
            !p.locals.some(l=>l.register===origin.a&&l.startPc<=origin.pc+origin.width&&l.endPc>origin.pc)){
            const old=keepResult.get(tested);
            keepResult.set(tested,old===undefined||old===result?result:null);
          }
        }
        continue;
      }
      if(er.open)continue;
      const parts:Expression[]=[],pending=[er.args[0]!];
      let fuel=7;
      while(pending.length&&fuel-->0){
        const node=bare(pending.pop()!);
        if(node.kind==="binary"&&node.op==="..")pending.push(node.right,node.left);
        else parts.push(node);
      }
      if(pending.length||parts.length!==3)continue;
      const [head,converted,tail]=parts;
      if(head?.kind!=="literal"||typeof head.value!=="string"||!/^[A-Z][A-Za-z_]{1,27} $/.test(head.value)||
        tail?.kind!=="literal"||typeof tail.value!=="string"||converted?.kind!=="call"||converted.open||
        converted.args.length!==1||converted.evaluation?.ownerProtoId!==p.id||
        !builtin(bare(converted.callee),"tostring")||owners.get(bare(converted.args[0]!))!==subject)continue;
      const exact=lookupExample.exec(tail.value)?.[1],label=head.value.trim().toLowerCase();
      if(exact!==label||!isValidIdentifier(label)||label===subject.name||types.has(label)||types.has(subject.name)||
        baseline.globals.has(label)||baseline.globals.has(subject.name)||
        subject.reads.some(r=>r.declarationRoot||owners.get(r.node)!==subject)||
        p.locals.some(l=>l.register===subject.declarationIndex&&l.startPc===0&&l.endPc>0&&l.name!==label))continue;
      const old=keep.get(subject);
      keep.set(subject,old===undefined||old?.label===label?{label,fn}:null);
    }
  }
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const same=()=>{
    const next=analyzeBindings(ast.body);
    return next.globals.size===baseline.globals.size&&[...baseline.globals].every(g=>next.globals.has(g))&&
      next.globalWrites.size===baseline.globalWrites.size&&[...baseline.globalWrites].every(g=>next.globalWrites.has(g))&&
      next.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=next.bindings[i]!;
        return a.scope===b.scope&&a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.captured===b.captured&&
          a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,j)=>key(r)===key(b.reads[j]!))&&a.writes.every((r,j)=>key(r)===key(b.writes[j]!));
      });
  };
  let attempts=32;
  for(const [param,proof] of keep){
    if(!proof||attempts--<=0)continue;
    const rename=(x:string)=>{proof.fn.params[param.declarationIndex!]=x;for(const r of param.reads)r.node.name=x;};
    rename(proof.label);
    if(!same())rename(param.name);
  }
  for(const [binding,label] of keepResult){
    if(!label||attempts--<=0||binding.declaration.kind!=="local")continue;
    const decl=binding.declaration;
    const apply=(name:string)=>{
      decl.names[0]=name;
      for(const r of binding.reads)r.node.name=name;
    };
    apply(label);
    if(!same())apply(binding.name);
  }
  return ast;
}
