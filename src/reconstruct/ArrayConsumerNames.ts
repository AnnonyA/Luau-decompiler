import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Expression|Statement;
const denseOps=new Set(["at","slice","take","takeLast","drop","dropLast","chunk","removeIndex","removeIndices","insertAt","updateAt","find","findLast","reverse","shuffle","sort"]);
const ungroup=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
function field(e:Expression):[Expression,string]|undefined{
  if(e.kind==="property")return [e.object,e.name];
  if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")return [e.table,e.key.value];
}

/** Annotate a known dense array binding with its collection role when every
 * consumer reads it through a typed array namespace or a proved positional
 * operation. Do not overwrite native labels or infer from a file/test name. */
export function recoverArrayConsumerNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const baseline=analyzeBindings(ast.body), candidates=baseline.bindings.filter(b=>
    b.declaration.kind==="local"&&b.declaration.names.length===1&&b.declaration.values.length===1&&
    b.declarationIndex===0&&/^list\d*$/.test(b.name)&&!nativeNames.has(b.name)&&!b.writes.length&&
    !b.captured&&b.reads.length>0&&b.reads.length<=32);
  if(!candidates.length||baseline.globals.has("array")||baseline.globalWrites.has("script")||
    baseline.globalWrites.has("require")||["getfenv","setfenv","_G"].some(x=>baseline.globals.has(x)))return ast;
  const bindings=new Map<object,LexicalBinding|null>(),parents=new Map<object,Node|null>(),typeNames=new Set<string>();
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const prior=bindings.get(node);bindings.set(node,prior===undefined||prior===b?b:null);
  }
  const todo:[unknown,Node?][]=[[ast.body]];let budget=80000;
  while(todo.length&&budget-->0){
    const [value,parent]=todo.pop()!;
    if(!value||typeof value!=="object")continue;
    const n=value as Node;
    const isNode=typeof n.kind==="string";
    if(isNode&&parent){const prior=parents.get(n);parents.set(n,prior===undefined||prior===parent?parent:null);}
    const next=isNode?n:parent;
    for(const [k,v] of Object.entries(value)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const x of Array.isArray(v)?v:[v])if(typeof x==="string")for(const name of x.match(/[A-Za-z_]\w*/g)??[])typeNames.add(name);
      }else todo.push([v,next]);
    }
  }
  if(todo.length||typeNames.has("array"))return ast;
  function localValue(e:Expression):Expression|undefined{
    e=ungroup(e);
    const b=bindings.get(e),d=b?.declaration;
    return b&&!b.writes.length&&d?.kind==="local"&&d.names.length===1&&d.values.length===1?ungroup(d.values[0]!):undefined;
  }
  function arraySink(call:Extract<Expression,{kind:"call"}>):boolean{
    const v=localValue(call.callee)??ungroup(call.callee),direct=field(v);
    const op=direct&&field(direct[0]);
    if(op?.[1]==="Array"&&direct&&/^[a-z][a-zA-Z]*$/.test(direct[1]))return true;
    if(v.kind!=="call"||v.open||v.args.length!==1||v.callee.kind!=="identifier"||
      v.callee.name!=="require"||bindings.has(v.callee))return false;
    const imported=field(ungroup(v.args[0]!)),root=imported&&field(ungroup(imported[0]));
    if(!imported||!root||root[1]!=="Parent"||root[0].kind!=="identifier"||root[0].name!=="script"||
      bindings.has(root[0])||!denseOps.has(imported[1]))return false;
    if(["reverse","shuffle","sort"].includes(imported[1]))return call.args.length===1;
    return call.args.slice(1).some(e=>{
      e=ungroup(e);
      if(e.kind==="unary"&&e.op==="-")e=ungroup(e.argument);
      return e.kind==="literal"&&typeof e.value==="number"&&Number.isSafeInteger(e.value);
    });
  }
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  let attempts=24;
  for(const b of candidates){
    const d=b.declaration;if(d.kind!=="local"||typeNames.has(b.name))continue;
    const value=d.values[0]!;
    if(value.kind!=="table"||value.fields.length<2||value.fields.length>128||
      value.fields.some(x=>x.key||x.name!==undefined||x.value.kind!=="literal"||x.value.value===null))continue;
    let consumers=0;
    if(b.reads.some(r=>{
      if(r.declarationRoot||bindings.get(r.node)!==b)return true;
      let node:Node=r.node,p=parents.get(node);
      if(p?.kind==="paren"){node=p;p=parents.get(p);}
      if(p?.kind==="index"&&p.table===node&&p.key.kind==="literal"&&
        typeof p.key.value==="number"&&Number.isSafeInteger(p.key.value)&&p.key.value>0)return false;
      if(p?.kind==="unary"&&p.op==="#"&&p.argument===node)return false;
      if(p?.kind!=="call"||p.open||p.args[0]!==node||!arraySink(p))return true;
      consumers++;
      return false;
    })||!consumers)continue;
    if(attempts--<=0)break;
    const rename=(v:string)=>{d.names[0]=v;for(const {node} of b.reads)node.name=v;};
    rename("array");
    const after=analyzeBindings(ast.body);
    if(after.globals.size!==baseline.globals.size||after.bindings.length!==baseline.bindings.length||
      [...baseline.globals].some(x=>!after.globals.has(x))||
      baseline.bindings.some((a,i)=>{
        const n=after.bindings[i]!;
        return n.scope!==a.scope||n.declaration!==a.declaration||n.declarationIndex!==a.declarationIndex||
          n.reads.length!==a.reads.length||n.writes.length!==a.writes.length||n.captured!==a.captured||
          a.reads.some((r,j)=>key(r)!==key(n.reads[j]!))||a.writes.some((r,j)=>key(r)!==key(n.writes[j]!));
      }))rename(b.name);
  }
  return ast;
}
