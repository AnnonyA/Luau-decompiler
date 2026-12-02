import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Expression|Statement;
type Call=Extract<Expression,{kind:"call"}>;
type Use={source:LexicalBinding;dictionary:boolean};

/** Recover the element/key arguments of a test over a standard collection.
 * Its return is only tested for truthiness, so it remains any, never boolean. */
export function recoverCollectionPredicateContracts(ast:Chunk):Chunk {
  const tail=ast.body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const top=tail.values[0]!;
  const exportBinding=top.kind==="identifier"?owners.get(top):undefined;
  const candidate=top.kind==="function-expr"?top:exportBinding&&!exportBinding.writes.length?exportBinding.declaration:undefined;
  if(!candidate||(candidate.kind!=="function-decl"&&candidate.kind!=="function-expr")||!candidate.returnType||candidate.isVararg)return ast;
  const fn=candidate;
  const parents=new Map<object,Node>(), ambiguous=new Set<object>();
  const usedTypes=new Set<string>();
  function visit(value:unknown,parent?:Node):void{
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach(child=>visit(child,parent));return;}
    if(parent){
      if(parents.has(value)&&parents.get(value)!==parent)ambiguous.add(value);
      else parents.set(value,parent);
    }
    const n=value as Node;
    for(const [k,v] of Object.entries(value)){
      if(k==="types"||k==="paramTypes"||k==="returnType"||k==="genericParams"||k==="varargType"){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])usedTypes.add(name);
      }else visit(v,typeof n.kind==="string"?n:parent);
    }
  }
  visit(fn);
  function isTest(call:Call):boolean{
    let value:Node=call;
    for(let depth=0;depth<12&&!ambiguous.has(value);depth++){
      const p=parents.get(value);
      if(!p)return false;
      if((p.kind==="if"||p.kind==="if-expr")&&p.test===value)return true;
      if(p.kind!=="paren"&&!(p.kind==="unary"&&p.op==="not")&&
        !(p.kind==="binary"&&(p.op==="and"||p.op==="or")))return false;
      value=p;
    }
    return false;
  }
  function usedAsPredicate(call:Call):Use|undefined{
    if(call.open||call.args.length!==3||!isTest(call))return;
    const [value,key,array]=call.args;
    const v=owners.get(value!),k=owners.get(key!),a=owners.get(array!);
    if(!v||!k||!a||v.captured||k.captured||v.writes.length||k.writes.length||
      v.declarationIndex!==1||k.declarationIndex!==0||
      v.declaration!==k.declaration||k.declaration.kind!=="generic-for"||
      a.declaration!==fn||a.scope!==fn.body||a.writes.length||a.declarationIndex===undefined)return;
    const iter=k.declaration.iterators[0];
    if(k.declaration.iterators.length!==1||iter?.kind!=="call"||iter.open||
      iter.callee.kind!=="identifier"||owners.has(iter.callee)||globalWrites.has(iter.callee.name)||
      !["pairs","ipairs"].includes(iter.callee.name)||iter.args.length!==1||owners.get(iter.args[0]!)!==a)return;
    return {source:a,dictionary:iter.callee.name==="pairs"};
  }
  for(const b of bindings){
    if(b.declaration!==fn||b.scope!==fn.body||b.declarationIndex===undefined||
      fn.paramTypes?.[b.declarationIndex]||b.captured||b.writes.length>1||!b.reads.length)continue;
    const allowed=new Set<object>();
    const optional=b.writes.length===1;
    if(optional){
      const write=b.writes[0]!.statement;
      if(write.kind!=="assign"||write.targets.length!==1||owners.get(write.targets[0]!)!==b||write.values.length!==1)continue;
      const selected=write.values[0]!;
      if(selected.kind!=="if-expr"||selected.branches.length||owners.get(selected.consequent)!==b||
        selected.test.kind!=="binary"||selected.test.op!=="=="||
        selected.test.right.kind!=="literal"||selected.test.right.value!=="function")continue;
      const call=selected.test.left;
      if(call.kind!=="call"||call.open||call.callee.kind!=="identifier"||owners.has(call.callee)||
        globalWrites.has(call.callee.name)||!["type","typeof"].includes(call.callee.name)||
        call.args.length!==1||owners.get(call.args[0]!)!==b)continue;
      allowed.add(selected.consequent);allowed.add(call.args[0]!);
    }
    let use:Use|undefined,calls=0;
    const consistent=b.reads.every(({node})=>{
      if(ambiguous.has(node)||owners.get(node)!==b)return false;
      if(allowed.has(node))return true;
      const parent=parents.get(node);
      if(parent?.kind!=="call"||parent.callee!==node)return false;
      const next=usedAsPredicate(parent);
      if(!next||use&&(use.source!==next.source||use.dictionary!==next.dictionary))return false;
      use=next;calls++;
      return true;
    });
    if(!consistent||!use||!calls||use.source===b)continue;
    const {source,dictionary}=use;
    const generics=dictionary?["K","V"]:["T"], aggregate=dictionary?"{ [K]: V }":"{ T }";
    const sourceIndex=source.declarationIndex!;
    if(fn.genericParams){
      if(fn.genericParams.join(",")!==generics.join(",")||fn.paramTypes?.[sourceIndex]!==aggregate)continue;
    }else if(generics.some(n=>usedTypes.has(n))||fn.paramTypes?.[sourceIndex]||fn.returnType!=="boolean")continue;
    const signature=dictionary?"(value: V, key: K, dictionary: { [K]: V }) -> any":"(value: T, index: number, array: { T }) -> any";
    const params=fn.paramTypes?.slice()??[];
    params[sourceIndex]=aggregate;
    params[b.declarationIndex]=optional?`(${signature})?`:signature;
    fn.genericParams=generics;
    fn.paramTypes=params;
    break;
  }
  return ast;
}
