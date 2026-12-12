import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";

function field(e:Expression):{object:Expression;key:string}|undefined{
  if(e.kind==="property")return {object:e.object,key:e.name};
  if(e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string")
    return {object:e.table,key:e.key.value};
}

/** A qualified suite label can name an otherwise anonymous relative module.
 * Require the suite body to read that exact exported member, from the exact
 * lexical module binding. Do not infer a name from a title alone. */
export function recoverQualifiedModuleNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk{
  const {bindings,globals,globalWrites}=bindingEpoch(ast.body);
  if(!globals.has("describe")||["describe","script","require"].some(n=>globalWrites.has(n))||
    ["getfenv","setfenv","_G"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const candidates=new Set(bindings.filter(b=>{
    const d=b.declaration;
    if(d.kind!=="local"||d.names.length!==1||d.values.length!==1||
       b.writes.length||b.reads.length<2||nativeNames.has(b.name)||globals.has(b.name)||
       !/^Parent\d*$/.test(b.name)||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))return false;
    const value=d.values[0]!;
    if(value.kind!=="call"||value.open||value.args.length!==1||
       value.callee.kind!=="identifier"||value.callee.name!=="require"||owners.has(value.callee))return false;
    const relative=field(value.args[0]!);
    return relative?.key==="Parent"&&relative.object.kind==="identifier"&&
      relative.object.name==="script"&&!owners.has(relative.object);
  }));
  if(!candidates.size)return ast;
  const typeNames=new Set<string>(), labels=new Map<LexicalBinding,Set<string>>();
  const fields=new Map<LexicalBinding,Set<string>>();
  function visit(value:unknown):void{
    if(!value||typeof value!=="object")return;
    const node=value as Expression;
    const f=field(node);
    const binding=f&&owners.get(f.object);
    if(binding&&candidates.has(binding)){
      const seen=fields.get(binding)??new Set();
      seen.add(f!.key);
      fields.set(binding,seen);
    }
    if(node.kind==="call"&&node.callee.kind==="identifier"&&node.callee.name==="describe"&&
       !owners.has(node.callee)&&node.args.length===2&&!node.open){
      const [title,callback]=node.args;
      const qualified=title?.kind==="literal"&&typeof title.value==="string"
        ? /^([A-Z][A-Za-z0-9_]*)\.([A-Za-z][A-Za-z0-9_]*)$/.exec(title.value):null;
      if(qualified&&callback?.kind==="function-expr"){
        const witnesses=new Set<LexicalBinding>();
        const pending:unknown[]=[callback.body];
        let fuel=30_000;
        while(pending.length&&fuel-->0){
          const child=pending.pop();
          if(!child||typeof child!=="object")continue;
          const f=field(child as Expression),owner=f&&owners.get(f.object);
          if(f?.key===qualified[2]&&owner&&candidates.has(owner))witnesses.add(owner);
          pending.push(...Object.values(child));
        }
        if(!pending.length&&witnesses.size===1){
          const owner=[...witnesses][0]!;
          const names=labels.get(owner)??new Set();
          names.add(qualified[1]!);
          labels.set(owner,names);
        }
      }
    }
    for(const [k,v] of Object.entries(value)){
      if(k==="types"||k==="paramTypes"||k==="returnType"){
        for(const text of Array.isArray(v)?v:[v])if(typeof text==="string")
          for(const n of text.match(/[A-Za-z_]\w*/g)??[])typeNames.add(n);
      }else visit(v);
    }
  }
  visit(ast.body);
  const used=new Set([...globals,...bindings.map(b=>b.name),...typeNames]);
  const replacements=new Map<object,object>();
  for(const [binding, names] of labels){
    const decl=binding.declaration;
    if(decl.kind!=="local"||names.size!==1||(fields.get(binding)?.size??0)<2||typeNames.has(binding.name))continue;
    const name=[...names][0]!;
    if(used.has(name))continue;
    used.add(name);
    replacements.set(decl.names,[name]);
    for(const {node} of binding.reads)replacements.set(node,{...node,name});
  }
  return replacements.size?replaceReferences(ast,replacements):ast;
}
