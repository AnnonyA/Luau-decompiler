import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Block,Chunk,Expression,Statement} from "../ast/Ast.js";

type Fn=Extract<Expression|Statement,{kind:"function-expr"|"function-decl"}>;

/** The private value assembled, method-bound and returned by a constructor
 * is its receiver. Keep source names and decline any capture of another self. */
export function recoverConstructorReceiverNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk{
  const {bindings,globals,globalWrites}=bindingEpoch(ast.body);
  if(!globals.has("setmetatable")||globalWrites.has("setmetatable")||
     ["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const candidates=bindings.filter(b=>b.declaration.kind==="local"&&b.declaration.names.length===1&&
    b.declaration.values.length===1&&/^object\d*$/.test(b.name)&&!nativeNames.has(b.name)&&
    !globals.has(b.name)&&!b.writes.length&&b.reads.length>=2);
  if(!candidates.length)return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  function resolve(value:Expression):Expression|undefined {
    let expr=value;
    for(let depth=0;depth<8;depth++){
      if(expr.kind==="paren"){expr=expr.expression;continue;}
      if(expr.kind!=="identifier")return expr;
      const b=owners.get(expr),d=b?.declaration;
      if(!b||b.writes.length||d?.kind!=="local"||d.names.length!==1||d.values.length!==1)return;
      expr=d.values[0]!;
    }
  }
  const frames=new Map<Block,Fn>();
  const receiverReads=new Set<object>(), typeNames=new Set<string>();
  function visit(value:unknown):void{
    if(!value||typeof value!=="object")return;
    const node=value as Expression|Statement;
    if(node.kind==="function-decl"||node.kind==="function-expr")frames.set(node.body,node);
    if(node.kind==="property"||node.kind==="method-call")receiverReads.add(node.object);
    else if(node.kind==="index")receiverReads.add(node.table);
    for(const [k,v] of Object.entries(value)){
      if(k==="types"||k==="paramTypes"||k==="returnType"){
        for(const s of Array.isArray(v)?v:[v])if(typeof s==="string")
          for(const t of s.match(/[A-Za-z_]\w*/g)??[])typeNames.add(t);
      }else visit(v);
    }
  }
  visit(ast.body);
  const last=ast.body.statements.at(-1), exported=last?.kind==="return"&&last.values.length===1?last.values[0]:undefined;
  const binding=exported?.kind==="identifier"?owners.get(exported):undefined;
  const exportedFn=exported?.kind==="function-expr"?exported:binding&&!binding.writes.length?binding.declaration:undefined;
  function indexedPrototype(meta:Expression):Expression|undefined{
    let m=resolve(meta);
    if(m?.kind==="call"&&m.args.length===1&&!m.open&&!globalWrites.has("table")){
      const callee=resolve(m.callee)??m.callee;
      if(callee.kind==="property"&&callee.name==="freeze"&&callee.object.kind==="identifier"&&
         callee.object.name==="table"&&!owners.has(callee.object))m=resolve(m.args[0]!);
    }
    if(m?.kind!=="table")return;
    const fields=m.fields.filter(f=>(f.name??(f.key?.kind==="literal"?f.key.value:undefined))==="__index");
    if(fields.length!==1)return;
    const prototype=resolve(fields[0]!.value);
    return prototype?.kind==="table"?prototype:undefined;
  }
  const replacements=new Map<object,object>(), taken=new Set<Fn>();
  for(const b of candidates){
    const d=b.declaration,fn=frames.get(b.scope);
    if(d.kind!=="local"||!fn||taken.has(fn)||typeNames.has(b.name)||typeNames.has("self")||
       fn.params.includes("self")||
       (fn!==exportedFn&&!(fn.kind==="function-decl"&&!fn.local&&/\.new$/.test(fn.name))))continue;
    const tail=fn.body.statements.at(-1);
    if(tail?.kind!=="return"||tail.values.length!==1||owners.get(tail.values[0]!)!==b||
       !b.reads.some(r=>receiverReads.has(r.node))||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const value=d.values[0]!;
    if(value.kind!=="call"||value.open||value.args.length!==2||
       value.callee.kind!=="identifier"||value.callee.name!=="setmetatable"||owners.has(value.callee))continue;
    const instance=resolve(value.args[0]!),prototype=indexedPrototype(value.args[1]!);
    if(instance?.kind!=="table"||!prototype||instance===prototype)continue;
    const local=analyzeBindings(fn.body);
    if(local.globals.has("self")||local.bindings.some(b=>b.name==="self"))continue;
    replacements.set(d.names,["self"]);
    for(const {node} of b.reads)replacements.set(node,{...node,name:"self"});
    taken.add(fn);
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
