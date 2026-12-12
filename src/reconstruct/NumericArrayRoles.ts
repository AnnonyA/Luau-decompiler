import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type NumericFor=Extract<Statement,{kind:"numeric-for"}>;
type Index=Extract<Expression,{kind:"index"}>;

/** Infer an array-like formal from both the length bound and a use of the
 * same loop index on that exact binding. Preserve original debug spellings. */
export function recoverNumericArrayRoles(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk {
  const loops:NumericFor[]=[],indices:Index[]=[];
  function visit(node:unknown):void{
    if(node===null||typeof node!=="object")return;
    const n=node as NumericFor|Index;
    if(n.kind==="numeric-for")loops.push(n);
    else if(n.kind==="index")indices.push(n);
    for(const child of Object.values(node))visit(child);
  }
  visit(ast.body);
  if(!loops.length||!indices.length)return ast;
  const {globals,bindings}=bindingEpoch(ast.body);
  if(globals.has("array")||bindings.some(b=>b.name==="array"))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  // Numeric traversal establishes a sequence role, but not a spelling
  // for arbitrary private helpers: they may deliberately say "list".
  // The neutral public API term "array" is useful for a direct export only.
  const tail=ast.body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const exported=tail.values[0]!;
  const owner=exported.kind==="identifier"?owners.get(exported):undefined;
  const publicFunction=exported.kind==="function-expr"?exported:owner&&!owner.writes.length?owner.declaration:undefined;
  if(!publicFunction||(publicFunction.kind!=="function-decl"&&publicFunction.kind!=="function-expr"))return ast;
  const sources=new Map<NumericFor,Set<LexicalBinding>>();
  for(const access of indices) {
    if(access.key.kind!=="identifier"||access.table.kind!=="identifier")continue;
    const index=owners.get(access.key),collection=owners.get(access.table);
    if(!index||index.captured||index.writes.length||index.declaration.kind!=="numeric-for"||!collection)continue;
    const relevant=sources.get(index.declaration)??new Set();
    relevant.add(collection);
    sources.set(index.declaration,relevant);
  }
  const replacements=new Map<object,object>(), functions=new Set<object>();
  for(const loop of loops)for(const boundary of [loop.start,loop.stop]){
    let expr=boundary;
    for(let depth=0;expr.kind==="paren"&&depth<8;depth++)expr=expr.expression;
    if(expr.kind!=="unary"||expr.op!=="#"||expr.argument.kind!=="identifier")continue;
    const b=owners.get(expr.argument);
    if(!b||globals.has(b.name)||b.captured||b.writes.length||b.reads.some(r=>r.declarationRoot)||!sources.get(loop)?.has(b)||
       !/^(?:list|items|p|arg)\d*$/.test(b.name)||nativeNames.has(b.name))continue;
    const fn=b.declaration;
    if(fn!==publicFunction||fn.body!==b.scope||
       b.declarationIndex===undefined||functions.has(fn))continue;
    const params=fn.params.slice();
    params[b.declarationIndex]="array";
    replacements.set(fn.params,params);
    for(const {node} of b.reads)replacements.set(node,{...node,name:"array"});
    functions.add(fn);
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
