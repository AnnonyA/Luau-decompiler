import { analyzeBindings, replaceReferences, type LexicalBinding } from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type { Chunk, Expression } from "../ast/Ast.js";

/** A directly exported copy-and-key update has independently visible
 * key, value, and result roles. It does not prove an array/dictionary type,
 * actual source spellings, or that the copy callee is pure. */
export function recoverIndexedStoreRoles(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk {
  const exit=ast.body.statements.at(-1);
  if(exit?.kind!=="return"||exit.values.length!==1)return ast;
  const {bindings,globals}=bindingEpoch(ast.body);
  if(["getfenv","setfenv","_G"].some(x=>globals.has(x)))return ast;
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const binding of bindings)for(const r of [...binding.reads,...binding.writes]){
    const old=owners.get(r.node);
    owners.set(r.node,old===undefined||old===binding?binding:null);
  }
  const exported=exit.values[0]!;
  const binding=owners.get(exported);
  const fn=exported.kind==="function-expr"?exported:
    binding&&!binding.writes.length?binding.declaration:undefined;
  if((fn?.kind!=="function-decl"&&fn?.kind!=="function-expr")||fn.params.length<2||fn.params.length>3||
    fn.isVararg||fn.body.statements.length!==3)return ast;
  const [copy,assign,ret]=fn.body.statements;
  if(copy?.kind!=="local"||copy.names.length!==1||copy.values.length!==1||
    assign?.kind!=="assign"||assign.targets.length!==1||assign.values.length!==1||
    ret?.kind!=="return"||ret.values.length!==1)return ast;
  const producer=copy.values[0]!, indexed=assign.targets[0]!, stored=assign.values[0]!;
  if(producer.kind!=="call"||producer.open||producer.args.length!==1||
     indexed.kind!=="index"||indexed.key.kind!=="identifier"||indexed.table.kind!=="identifier")return ast;
  const formal=(b:LexicalBinding|null|undefined):b is LexicalBinding=>
    !!b&&b.declaration===fn&&b.scope===fn.body&&b.declarationIndex!==undefined&&!b.captured&&!b.writes.length;
  const arg=owners.get(producer.args[0]!), key=owners.get(indexed.key), value=owners.get(stored);
  if(!formal(arg)||!formal(key)||arg===key||key.declarationIndex!==1||arg.declarationIndex!==0)return ast;
  if(fn.params.length===3? !formal(value)||value===key||value===arg||value.declarationIndex!==2 :
      stored.kind!=="literal"||stored.value!==null)return ast;
  const result=owners.get(indexed.table);
  if(!result||result.declaration!==copy||result.captured||result.writes.length||result.reads.length!==2||
    owners.get(ret.values[0]!)!==result)return ast;
  // A source-level typeof annotation can refer to a local spelling. Do not
  // rename any of those raw tokens or capture a new one.
  const types=new Set<string>(), nodes:unknown[]=[fn];
  let budget=900;
  while(nodes.length){
    if(--budget===0)return ast;
    const node=nodes.pop();
    if(!node||typeof node!=="object")continue;
    for(const [k,v] of Object.entries(node)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const word of t.match(/[a-zA-Z_]\w*/g)??[])types.add(word);
      }else nodes.push(v);
    }
  }
  const occupied=new Map<string,number>();
  for(const b of bindings)occupied.set(b.name,(occupied.get(b.name)??0)+1);
  const edits=new Map<object,object>(), params=fn.params.slice();
  const rename=(b:LexicalBinding,next:string,shape:RegExp)=>{
    if(b.name===next||nativeNames.has(b.name)||types.has(next)||types.has(b.name)||
      globals.has(next)||occupied.get(next)||!shape.test(b.name)||
      b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))return;
    if(b===result)edits.set(copy.names,[next]);
    else params[b.declarationIndex!]=next;
    for(const r of b.reads)edits.set(r.node,{...r.node,name:next});
    occupied.set(b.name,occupied.get(b.name)!-1);
    occupied.set(next,1);
  };
  rename(result,"result",/^(?:value|data|out|output|tbl|items|list|copy)\d*$/);
  rename(key,"key",/^(?:p|b|arg|var|data|value)\d*$/);
  if(value)rename(value,"value",/^(?:p|c|arg|var|data|item)\d*$/);
  if(!edits.size)return ast;
  edits.set(fn.params,params);
  return replaceReferences(ast,edits);
}
