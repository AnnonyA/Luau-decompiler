import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement,TableField} from "../ast/Ast.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
type Assign=Extract<Statement,{kind:"assign"}>;
type Method=Extract<Expression,{kind:"method-call"}>;
const field=(e:Expression)=>e.kind==="property"?{base:e.object,key:e.name}:
  e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string"?{base:e.table,key:e.key.value}:undefined;
const name=(f:TableField)=>f.list?undefined:f.name??(f.key?.kind==="literal"?f.key.value:undefined);

/** A locally stored function can still be a method receiver. Require an
 * authenticated local prototype table, a unique adjacent installation, and
 * an actual NAMECALL from parameter zero to another method on that prototype.
 * Do not move closure creation or change the declaration to colon syntax. */
export function recoverPrototypeReceiverNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk{
  const assigns:Assign[]=[],methods:Method[]=[];
  const todo:unknown[]=[ast.body];
  const types=new Set<string>();
  let fuel=110_000;
  while(todo.length){
    if(fuel--===0)return ast;
    const v=todo.pop(); if(!v||typeof v!=="object")continue;
    const st=v as Statement,e=v as Expression;
    if(st.kind==="assign")assigns.push(st);
    if(e.kind==="method-call"&&e.evaluation&&e.object.kind==="identifier")methods.push(e);
    for(const [k,x] of Object.entries(v)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(x)?x:[x])if(typeof t==="string")
          for(const n of t.match(/[A-Za-z_]\w*/g)??[])types.add(n);
      }else todo.push(x);
    }
  }
  if(!assigns.length||!methods.length||types.has("self"))return ast;
  const baseline=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G","self"].some(n=>baseline.globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>(),byDecl=new Map<object,LexicalBinding[]>();
  for(const b of baseline.bindings){
    const list=byDecl.get(b.declaration)??[];
    list.push(b);byDecl.set(b.declaration,list);
    for(const {node} of [...b.reads,...b.writes]){
      const old=owners.get(node);
      owners.set(node,old===undefined||old===b?b:null);
    }
  }
  const hasPrototype=(b:LexicalBinding)=>{
    const init=b.declaration.kind==="local"&&b.declaration.values.length===1?b.declaration.values[0]:undefined;
    if(b.writes.length||init?.kind!=="table")return false;
    const slots=init.fields.filter(f=>name(f)==="prototype");
    return slots.length===1&&slots[0]?.value.kind==="table";
  };
  const roots=new Map<LexicalBinding,Map<string,Fn|null>>();
  for(const st of assigns){
    if(st.targets.length!==1||st.values.length!==1)continue;
    const target=field(st.targets[0]!);
    const p=target&&field(target.base);
    if(p?.key!=="prototype"||p.base.kind!=="identifier")continue;
    const root=owners.get(p.base);
    if(!root||!hasPrototype(root))continue;
    const rhs=st.values[0]!, f=owners.get(rhs);
    if(!f||f.captured||f.writes.length||f.reads.length!==1||f.reads[0]?.statement!==st||
       f.declaration.kind!=="function-decl"||!f.declaration.local)continue;
    const at=f.scope.statements.indexOf(f.declaration);
    if(at<0||f.scope.statements[at+1]!==st)continue;
    const members=roots.get(root)??new Map<string,Fn|null>();
    roots.set(root,members);
    members.set(target!.key,members.has(target!.key)?null:f.declaration);
  }
  const writes=new Map<LexicalBinding,Map<string,number>>();
  for(const st of assigns)for(const t of st.targets){
    const f=field(t);
    if(f?.key==="prototype"&&f.base.kind==="identifier"){
      const b=owners.get(f.base);if(b)roots.delete(b);
    }
    const p=f&&field(f.base);
    if(p?.key!=="prototype"||p.base.kind!=="identifier")continue;
    const root=owners.get(p.base);
    if(!root||!roots.has(root))continue;
    const count=writes.get(root)??new Map<string,number>();
    count.set(f!.key,(count.get(f!.key)??0)+1);writes.set(root,count);
  }
  for(const [r,members] of roots){
    for(const key of members.keys())if(writes.get(r)?.get(key)!==1)members.delete(key);
  }
  if(!roots.size)return ast;
  const invoked=new Map<LexicalBinding,Set<string>>();
  for(const method of methods){
    const b=owners.get(method.object);if(!b)continue;
    const names=invoked.get(b)??new Set<string>();names.add(method.name);invoked.set(b,names);
  }
  const ref=(x:Reference)=>x.declarationRoot?x.statement:x.node;
  const equivalent=()=>{
    const current=analyzeBindings(ast.body);
    return current.globals.size===baseline.globals.size&&[...current.globals].every(g=>baseline.globals.has(g))&&
      current.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=current.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&
          a.captured===b.captured&&a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,k)=>ref(r)===ref(b.reads[k]!))&&a.writes.every((r,k)=>ref(r)===ref(b.writes[k]!));
      });
  };
  let budget=48;
  for(const members of roots.values())for(const [key,fn] of members){
    if(!fn||fn.firstParameterDebugName!==undefined)continue;
    const b=byDecl.get(fn)?.find(x=>x.scope===fn.body&&x.declarationIndex===0);
    if(!b||b.writes.length||b.captured||!/^object\d*$/.test(b.name)||nativeNames.has(b.name)||types.has(b.name)||
       b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b)||
       ![...(invoked.get(b)??[])].some(k=>k!==key&&members.get(k)!=null)||budget--<=0)continue;
    const rename=(newName:string)=>{fn.params[0]=newName;for(const r of b.reads)r.node.name=newName;};
    rename("self");
    if(!equivalent())rename(b.name);
  }
  return ast;
}
