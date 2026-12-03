import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";

const moduleMembers=new Set(["resolve","reject","delay","all","Status","onUnhandledRejection"]);
const shape=/^parent\d*$/;

/** A callback constructor exported by a known promise module creates a
 * promise, not a generic parent reference. This is a descriptive fallback
 * for stripped code; original debug labels and lexical bindings win. */
export function recoverPromiseRoleNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const uses:Array<{key:string,receiver:Expression}>=[];
  const types=new Set<string>();
  const nodes:unknown[]=[ast.body];
  while(nodes.length){
    const value=nodes.pop();
    if(!value||typeof value!=="object")continue;
    const e=value as Expression;
    if(e.kind==="property"&&e.object.kind==="identifier"&&moduleMembers.has(e.name))
      uses.push({key:e.name,receiver:e.object});
    for(const [key,child] of Object.entries(value)){
      if(key==="types"||key==="paramTypes"||key==="returnType"||key==="varargType"||key==="genericParams"){
        for(const t of Array.isArray(child)?child:[child])if(typeof t==="string")
          for(const id of t.match(/[A-Za-z_]\w*/g)??[])types.add(id);
      }else nodes.push(child);
    }
  }
  if(uses.length<2||types.has("promise"))return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.bindings.length>1800||baseline.globals.has("promise")||
    baseline.globalWrites.has("require")||["getfenv","setfenv","_G"].some(n=>baseline.globals.has(n)))return ast;
  const references=new Map<object,LexicalBinding|null>();
  for(const b of baseline.bindings)for(const {node} of b.reads){
    const prior=references.get(node);
    references.set(node,prior===undefined||prior===b?b:null);
  }
  const members=new Map<LexicalBinding,Set<string>>();
  for(const {key,receiver} of uses){
    const bound=references.get(receiver);
    if(!bound||bound.name!=="Promise"||bound.writes.length)continue;
    const d=bound.declaration, value=d.kind==="local"&&d.values.length===1?d.values[0]:undefined;
    if(value?.kind!=="call"||value.callee.kind!=="identifier"||value.callee.name!=="require"||references.has(value.callee))continue;
    let keys=members.get(bound);if(!keys){keys=new Set();members.set(bound,keys);}
    keys.add(key);
  }
  const rename:Array<{old:string;write(name:string):void}>=[];
  for(const b of baseline.bindings){
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||d.definition?.debugName||d.debugDeclaration||
      nativeNames.has(b.name)||!shape.test(b.name)||!b.reads.length||b.writes.length||types.has(b.name)||
      b.reads.some(r=>r.declarationRoot||references.get(r.node)!==b))continue;
    const init=d.values[0];
    if(init?.kind!=="call"||init.open||init.args.length!==1||init.args[0]?.kind!=="function-expr"||
      init.callee.kind!=="property"||init.callee.name!=="new")continue;
    const module=references.get(init.callee.object);
    if(!module||(members.get(module)?.size??0)<2)continue;
    rename.push({old:b.name,write(name){
      d.names[0]=name;
      for(const r of b.reads)r.node.name=name;
    }});
    if(rename.length===64)break;
  }
  function equivalent():boolean{
    const current=analyzeBindings(ast.body);
    const ref=(v:Reference)=>v.declarationRoot?v.statement:v.node;
    return current.bindings.length===baseline.bindings.length&&current.globals.size===baseline.globals.size&&
      [...current.globals].every(g=>baseline.globals.has(g))&&baseline.bindings.every((a,i)=>{
        const b=current.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&
          a.captured===b.captured&&a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,j)=>ref(r)===ref(b.reads[j]!))&&a.writes.every((r,j)=>ref(r)===ref(b.writes[j]!));
      });
  }
  let budget=20;
  function apply(group:typeof rename):void {
    if(!group.length||budget--<=0)return;
    for(const candidate of group)candidate.write("promise");
    if(equivalent())return;
    for(const candidate of group)candidate.write(candidate.old);
    if(group.length>1){
      const pivot=group.length>>>1;
      apply(group.slice(0,pivot));
      apply(group.slice(pivot));
    }
  }
  apply(rename);
  return ast;
}
