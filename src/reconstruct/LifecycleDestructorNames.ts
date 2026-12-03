import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

function namedField(e:Expression):{base:Expression;name:string}|undefined {
  if(e.kind==="property")return {base:e.object,name:e.name};
  if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")return {base:e.table,name:e.key.value};
}

/** A private task assigned into an object's lifecycle slot is the object's
 * destructor only when the same closure actually clears that object's
 * scope and is queued for cleanup. Leave debug names and other tasks alone. */
export function recoverLifecycleDestructorNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const insertions:Extract<Expression,{kind:"call"}>[]=[];
  const types=new Set<string>();
  const stack:unknown[]=[ast.body];
  let budget=100_000;
  while(stack.length){
    if(budget--===0)return ast;
    const n=stack.pop();
    if(!n||typeof n!=="object")continue;
    const e=n as Expression;
    const s=n as Statement;
    if(s.kind==="assign"||s.kind==="compound-assign"){
      const targets=s.kind==="assign"?s.targets:[s.target];
      if(targets.some(p=>{
        const f=namedField(p);
        return f?.base.kind==="identifier"&&f.base.name==="table";
      }))return ast;
    }
    if(e.kind==="call"&&!e.open&&e.args.length===2){
      let callee=e.callee;
      while(callee.kind==="paren")callee=callee.expression;
      const f=namedField(callee);
      if(f?.name==="insert"&&f.base.kind==="identifier"&&f.base.name==="table"&&
        e.args[0]?.kind==="identifier"&&e.args[1]?.kind==="identifier")insertions.push(e);
    }
    for(const [key,value] of Object.entries(n)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(key)){
        for(const text of Array.isArray(value)?value:[value])if(typeof text==="string")
          for(const name of text.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else stack.push(value);
    }
  }
  if(!insertions.length||types.has("destroy"))return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globals.has("destroy")||bindings.some(b=>b.name==="destroy")||globalWrites.has("table")||
    ["getfenv","setfenv","_G"].some(name=>globals.has(name)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const prior=owners.get(node);
    owners.set(node,prior===undefined||prior===b?b:null);
  }
  const candidates=new Set<LexicalBinding>();
  for(const call of insertions){
    let callee=call.callee;
    while(callee.kind==="paren")callee=callee.expression;
    if(owners.has(namedField(callee)!.base))continue;
    const b=owners.get(call.args[1]!),scope=owners.get(call.args[0]!);
    const d=b?.declaration;
    if(!b||!scope||b.scope!==scope.scope||b.captured||b.writes.length||scope.writes.length||
      d?.kind!=="local"||d.names.length!==1||d.values.length!==1||d.debugDeclaration||d.definition?.debugName||
      !/^oldestTask\d*$/.test(b.name)||globals.has(b.name)||types.has(b.name)||nativeNames.has(b.name)||
      b.reads.length!==2||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const callback=d.values[0];
    if(callback?.kind!=="function-expr"||callback.params.length||callback.isVararg)continue;
    const clear=callback.body.statements[0];
    if(clear?.kind!=="assign"||clear.targets.length!==1||clear.values.length!==1||
      clear.values[0]?.kind!=="literal"||clear.values[0].value!==null)continue;
    const cleared=namedField(clear.targets[0]!);
    const owner=cleared?.base.kind==="identifier"?owners.get(cleared.base):undefined;
    if(cleared?.name!=="scope"||!owner||owner.scope!==b.scope||owner.writes.length)continue;
    const use=b.reads.find(r=>r.node===call.args[1]);
    const stored=b.reads.find(r=>r.node!==call.args[1]);
    const write=stored?.statement;
    if(!use||write?.kind!=="assign"||write.targets.length!==1||write.values.length!==1||write.values[0]!==stored?.node)continue;
    const field=namedField(write.targets[0]!);
    if(field?.name!=="oldestTask"||field.base.kind!=="identifier"||owners.get(field.base)!==owner)continue;
    const placed=b.scope.statements.indexOf(write),queued=b.scope.statements.indexOf(use.statement);
    if(placed<0||queued<=placed)continue;
    candidates.add(b);
  }
  if(candidates.size!==1)return ast;
  const b=[...candidates][0]!,d=b.declaration;
  if(d.kind!=="local")return ast;
  const changes=new Map<object,object>([[d.names,["destroy"]]]);
  for(const {node} of b.reads)changes.set(node,{...node,name:"destroy"});
  return replaceReferences(ast,changes);
}
