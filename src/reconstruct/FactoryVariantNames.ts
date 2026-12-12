import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";
import {lowerCamel} from "./NameEvidence.js";

function member(e:Expression):string|undefined{
  if(e.kind==="property")return e.name;
  if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")return e.key.value;
  if(e.kind==="literal"&&typeof e.value==="string")return e.value.split("/").at(-1);
}

/** An explicit mock/stub/no-op implementation is a variant of a named
 * factory product. Keep that distinction instead of using the production
 * product's generic name, but only with both lexical import witnesses. */
export function recoverFactoryVariantNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk{
  const {bindings,globals,globalWrites}=bindingEpoch(ast.body);
  if(globalWrites.has("require")||["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const used=new Set([...globals,...bindings.map(b=>b.name)]);
  const types=new Set<string>();
  const fieldReceivers=new Set<object>();
  function walk(value:unknown):void{
    if(!value||typeof value!=="object")return;
    const e=value as Expression;
    if(e.kind==="property"||e.kind==="method-call")fieldReceivers.add(e.object);
    else if(e.kind==="index")fieldReceivers.add(e.table);
    for(const [key,node] of Object.entries(value)){
      if(key==="types"||key==="paramTypes"||key==="returnType"){
        for(const t of Array.isArray(node)?node:[node])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      } else walk(node);
    }
  }
  walk(ast.body);
  function imported(reference:Expression):string|undefined{
    if(reference.kind!=="identifier"||globals.has(reference.name))return;
    const b=owners.get(reference), d=b?.declaration;
    if(!b||b.writes.length||d?.kind!=="local"||d.names.length!==1||d.values.length!==1)return;
    const value=d.values[0]!;
    if(value.kind!=="call"||value.open||value.args.length!==1||value.callee.kind!=="identifier"||
      value.callee.name!=="require"||owners.has(value.callee))return;
    const name=member(value.args[0]!);
    return name===b.name?name:undefined;
  }
  const replacements=new Map<object,object>();
  for(const b of bindings) {
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||b.writes.length||
      nativeNames.has(b.name)||globals.has(b.name)||types.has(b.name)||
      !b.reads.some(r=>fieldReceivers.has(r.node))||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const call=d.values[0]!;
    if(call.kind!=="call"||call.open||call.args.length!==1)continue;
    const factory=imported(call.callee),adapter=imported(call.args[0]!);
    const product=factory&&/^create([A-Z][\w]*[a-z][\w]*)$/.exec(factory)?.[1];
    const variant=adapter&&/^(Noop|NoOp|Mock|Stub)(?=[A-Z][A-Za-z0-9])/.exec(adapter)?.[1];
    if(!product||!variant||lowerCamel(product)!==b.name)continue;
    const name=variant.toLowerCase()+product;
    if(used.has(name)||types.has(name))continue;
    used.add(name);
    replacements.set(d.names,[name]);
    for(const {node} of b.reads)replacements.set(node,{...node,name});
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
