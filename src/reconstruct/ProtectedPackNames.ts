import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Local=Extract<Statement,{kind:"local"}>;
type Fn=Extract<Statement,{kind:"function-decl"}>;
type Call=Extract<Expression,{kind:"call"}>;

const unwrap=(value:Expression):Expression=>{
  while(value.kind==="paren")value=value.expression;
  return value;
};

/** A protected callback pack has three distinct roles: status, the length
 * counted including nil, and the table carrying its results. Recognize the
 * actual local wrapper and pack producer, not names imported from source. */
export function recoverProtectedPackNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk{
  const functions:Fn[]=[],tuples:Local[]=[],calls:Call[]=[];
  const types=new Set<string>(),pending:unknown[]=[ast.body];
  let fuel=130_000;
  while(pending.length){
    if(fuel--===0)return ast;
    const x=pending.pop(); if(!x||typeof x!=="object")continue;
    const st=x as Statement,e=x as Expression;
    if(st.kind==="function-decl"&&st.local&&st.isVararg)functions.push(st);
    if(st.kind==="local"&&(st.names.length===2||st.names.length===3)&&st.values.length===1&&st.values[0]?.kind==="call")tuples.push(st);
    if(e.kind==="call"&&e.args.length===3)calls.push(e);
    for(const [k,v] of Object.entries(x)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const label of t.match(/[A-Za-z_]\w*/g)??[])types.add(label);
      }else pending.push(v);
    }
  }
  if(!functions.length||!tuples.length)return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.bindings.length>3000||["getfenv","setfenv","_G"].some(n=>baseline.globals.has(n))||
      ["select","xpcall","pcall","unpack"].some(n=>baseline.globalWrites.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>(), declarations=new Map<object,LexicalBinding[]>();
  for(const b of baseline.bindings){
    const siblings=declarations.get(b.declaration)??[];
    siblings.push(b); declarations.set(b.declaration,siblings);
    for(const {node} of [...b.reads,...b.writes]){
      const old=owners.get(node); owners.set(node,old===undefined||old===b?b:null);
    }
  }
  const global=(e:Expression,name:string)=>{
    const a=unwrap(e);return a.kind==="identifier"&&a.name===name&&!owners.has(a);
  };
  const exactLocal=(e:Expression,fn:Fn):Expression=>{
    e=unwrap(e);
    const b=owners.get(e);
    if(b?.declaration.kind==="local"&&b.scope===fn.body&&!b.writes.length&&b.declaration.names.length===1&&
       b.declaration.values.length===1)return unwrap(b.declaration.values[0]!);
    return e;
  };
  const packs=new Set<Fn>(),pairs=new Set<Fn>(),wrappers=new Set<Fn>();
  for(const fn of functions){
    const ret=fn.body.statements.at(-1);
    if(fn.params.length>1||ret?.kind!=="return"||ret.values.length!==fn.params.length+2)continue;
    if(fn.params.length===1){
      const arg=owners.get(ret.values[0]!);
      if(!arg||arg.declaration!==fn||arg.scope!==fn.body||arg.declarationIndex!==0||arg.writes.length)continue;
    }
    const len=exactLocal(ret.values.at(-2)!,fn),list=exactLocal(ret.values.at(-1)!,fn);
    if(len.kind!=="call"||!global(len.callee,"select")||!len.open||len.args.length!==2||
       len.args[0]?.kind!=="literal"||len.args[0].value!=="#"||len.args[1]?.kind!=="vararg"||
       list.kind!=="table"||list.fields.length!==1||list.fields[0]?.name!==undefined||
       list.fields[0]?.key!==undefined||list.fields[0]?.value.kind!=="vararg")continue;
    (fn.params.length===1?packs:pairs).add(fn);
  }
  if(!packs.size&&!pairs.size)return ast;
  for(const fn of functions){
    const ret=fn.body.statements.at(-1), c=ret?.kind==="return"&&ret.values.length===1?ret.values[0]:undefined;
    if(c?.kind!=="call"||!c.open||c.args.length!==1)continue;
    const pack=owners.get(unwrap(c.callee)), nested=c.args[0];
    if(!pack||pack.writes.length||!packs.has(pack.declaration as Fn)||nested?.kind!=="call"||!nested.open||
       !(global(nested.callee,"xpcall")||global(nested.callee,"pcall"))||nested.args.at(-1)?.kind!=="vararg")continue;
    wrappers.add(fn);
  }
  if(!wrappers.size&&!pairs.size)return ast;
  const tupleUses=new Set<LexicalBinding>();
  for(const c of calls){
    if(!global(c.callee,"unpack")||c.args[1]?.kind!=="literal"||c.args[1].value!==1)continue;
    const table=owners.get(c.args[0]!),length=owners.get(c.args[2]!);
    if(table&&length&&table.declaration===length.declaration&&((table.declarationIndex===2&&length.declarationIndex===1)||(table.declarationIndex===1&&length.declarationIndex===0)))
      tupleUses.add(length);
  }
  const ref=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const equivalent=()=>{
    const after=analyzeBindings(ast.body);
    return after.globals.size===baseline.globals.size&&[...after.globals].every(x=>baseline.globals.has(x))&&
      after.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=after.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&
          a.captured===b.captured&&a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,k)=>ref(r)===ref(b.reads[k]!))&&a.writes.every((r,k)=>ref(r)===ref(b.writes[k]!));
      });
  };
  const roleLocals=(b:LexicalBinding,pattern:RegExp):b is LexicalBinding&{declaration:Local}=>
    b.declaration.kind==="local"&&b.declarationIndex!==undefined&&pattern.test(b.name)&&
    !nativeNames.has(b.name)&&!types.has(b.name)&&!baseline.globals.has(b.name)&&
    b.reads.length>0&&b.reads.every(r=>!r.declarationRoot&&owners.get(r.node)===b);
  const captures=(temp:LexicalBinding,tuple:Local)=>{
    const read=temp.reads.length===1?temp.reads[0]:undefined,stmt=read?.statement;
    if(!read||read.scope!==temp.scope||temp.writes.length||stmt?.kind!=="assign"||
      stmt.targets.length!==stmt.values.length||stmt.targets.length>2)return;
    const i=stmt.values.indexOf(read.node),where=temp.scope.statements.indexOf(stmt),at=temp.scope.statements.indexOf(tuple);
    if(i<0||at<0||where<=at||where>at+2)return;
    const target=stmt.targets[i]!,b=owners.get(target);
    if(!b||!b.captured||b.scope===temp.scope||b.writes.length!==1||b.writes[0]?.node!==target||
      b.declaration.kind!=="local"||b.declaration.names.length!==1||
      (b.declaration.values.length!==0&&(b.declaration.values[0]?.kind!=="literal"||b.declaration.values[0].value!==null)))return;
    return b;
  };
  function setRole(b:LexicalBinding&{declaration:Local},n:string){
    b.declaration.names[b.declarationIndex!]=n;
    for(const r of [...b.reads,...b.writes])r.node.name=n;
  }
  let trials=0;
  for(const tuple of tuples){
    const call=tuple.values[0] as Call;
    const wrapper=owners.get(unwrap(call.callee));
    if(!wrapper||wrapper.writes.length||tuple.debugDeclaration||tuple.types?.some(Boolean))continue;
    const slots=declarations.get(tuple);
    if(!slots||slots.length!==tuple.names.length)continue;
    if(slots.length===2){
      // A true count-plus-payload producer and a matched downstream unpack
      // distinguish this pair from arbitrary length-like tuple positions.
      if(!pairs.has(wrapper.declaration as Fn))continue;
      const length=slots.find(x=>x.declarationIndex===0),values=slots.find(x=>x.declarationIndex===1);
      if(!length||!values||length.writes.length||values.writes.length)continue;
      const a=call.open&&call.args.length===1?call.args[0]:undefined;
      if(a?.kind==="vararg"){
        const n=captures(length,tuple),v=captures(values,tuple);
        if(n&&v&&n!==v&&n.scope===v.scope&&roleLocals(n,/^(?:result|count|value)\d*$/)&&
          roleLocals(v,/^(?:result|list|values?)\d*$/)&&
          !types.has("argsLength")&&!types.has("args")&&!baseline.globals.has("argsLength")&&!baseline.globals.has("args")&&
          trials++<64){
          setRole(n,"argsLength");setRole(v,"args");
          if(!equivalent()){setRole(n,n.name);setRole(v,v.name);}
          else continue;
        }
      }
      const future=a?.kind==="method-call"&&a.name==="_unwrap"&&a.args.length===0;
      const labels=future?["resultLength","result"]:["length","values"];
      if((!future&&!tupleUses.has(length))||!roleLocals(length,/^(?:result|count|value)\d*$/)||
        !roleLocals(values,/^list\d*$/)||labels.some(n=>types.has(n)||baseline.globals.has(n))||trials++>=64)continue;
      setRole(length,labels[0]!);setRole(values,labels[1]!);
      if(!equivalent()){setRole(length,length.name);setRole(values,values.name);}
      continue;
    }
    if(!wrappers.has(wrapper.declaration as Fn))continue;
    for(const b of slots){
      const i=b.declarationIndex;
      if(i===undefined||b.writes.length||b.captured||nativeNames.has(b.name)||types.has(b.name)||
         baseline.globals.has(b.name)||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
      const target=i===0&&/^(?:success|result)\d*$/.test(b.name)&&b.reads.length?"ok":
        i===1&&/^(?:count|value)\d*$/.test(b.name)&&tupleUses.has(b)?"resultLength":
        i===2&&/^list\d*$/.test(b.name)&&b.reads.length?"result":undefined;
      if(!target||types.has(target)||trials++>=64)continue;
      tuple.names[i]=target;
      for(const r of b.reads)r.node.name=target;
      if(equivalent())continue;
      tuple.names[i]=b.name;
      for(const r of b.reads)r.node.name=b.name;
    }
  }
  return ast;
}
