import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

/** A lifecycle scope can look like a generic list because it receives a
 * cleanup task. Use the more descriptive role only when the very same
 * formal is also retained under the record's scope field. */
export function recoverLifecycleScopeNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const scopes:Expression[]=[], insertions:Extract<Expression,{kind:"call"}>[]=[];
  const types=new Set<string>();
  const unwind=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
  const fieldKey=(e:Expression):string|undefined=>{
    if(e.kind==="property")return e.name;
    if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")return e.key.value;
  };
  const todo:unknown[]=[ast.body];
  let fuel=100_000;
  while(todo.length){
    if(fuel--===0)return ast;
    const node=todo.pop();
    if(!node||typeof node!=="object")continue;
    const stmt=node as Statement;
    const writes=stmt.kind==="assign"?stmt.targets:stmt.kind==="compound-assign"?[stmt.target]:[];
    if(writes.some(target=>{
      const base=target.kind==="property"?target.object:target.kind==="index"?target.table:undefined;
      return base?.kind==="identifier"&&base.name==="table";
    }))return ast;
    const e=node as Expression;
    if(e.kind==="table"){
      for(const f of e.fields){
        if(f.list)continue;
        const key=f.name??(f.key?.kind==="literal"?f.key.value:undefined);
        if(key==="scope"&&f.value.kind==="identifier")scopes.push(f.value);
      }
    }else if(e.kind==="call"&&!e.open&&e.args.length===2){
      const callee=unwind(e.callee);
      if(fieldKey(callee)==="insert"&&e.args[0]?.kind==="identifier"&&e.args[1]?.kind==="identifier")insertions.push(e);
    }
    for(const [key,value] of Object.entries(node)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(key)){
        for(const text of Array.isArray(value)?value:[value])if(typeof text==="string")
          for(const name of text.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else todo.push(value);
    }
  }
  if(!scopes.length||!insertions.length||types.has("scope"))return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globals.has("scope")||bindings.some(b=>b.name==="scope")||
    ["getfenv","setfenv","_G"].some(g=>globals.has(g))||globalWrites.has("table"))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const prior=owners.get(node);
    owners.set(node,prior===undefined||prior===b?b:null);
  }
  const fieldScopes=new Set(scopes.map(e=>owners.get(e)));
  const candidates=new Set<LexicalBinding>();
  for(const call of insertions){
    const callee=unwind(call.callee),base=callee.kind==="property"?callee.object:callee.kind==="index"?callee.table:undefined;
    if(base?.kind!=="identifier"||base.name!=="table"||owners.has(base))continue;
    const b=owners.get(call.args[0]!),cleanup=owners.get(call.args[1]!);
    if(!b||!cleanup||b===cleanup||!fieldScopes.has(b)||b.writes.length||b.captured||
      !/^list\d*$/.test(b.name)||globals.has(b.name)||nativeNames.has(b.name)||types.has(b.name)||
      b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const fn=b.declaration,decl=cleanup.declaration;
    if((fn.kind!=="function-decl"&&fn.kind!=="function-expr")||b.scope!==fn.body||
      cleanup.scope!==fn.body||!decl||!(decl.kind==="function-decl"&&decl.local||
        decl.kind==="local"&&decl.values[cleanup.declarationIndex??0]?.kind==="function-expr"))continue;
    candidates.add(b);
  }
  if(candidates.size!==1)return ast;
  const b=[...candidates][0]!,fn=b.declaration;
  if((fn.kind!=="function-decl"&&fn.kind!=="function-expr")||b.declarationIndex===undefined)return ast;
  const params=fn.params.slice(), changes=new Map<object,object>([[fn.params,params]]);
  params[b.declarationIndex]="scope";
  for(const {node} of b.reads)changes.set(node,{...node,name:"scope"});
  return replaceReferences(ast,changes);
}
