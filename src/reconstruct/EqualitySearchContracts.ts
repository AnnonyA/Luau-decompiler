import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Node=Statement|Expression;
type Pair=[LexicalBinding,LexicalBinding];

/** Equality search retains an arbitrary needle and a nullable index.
 * Neither equality operands nor the bareness of an empty return change. */
export function recoverEqualitySearchContracts(ast:Chunk,nativeNames:ReadonlySet<string>,preserveCasing:boolean):Chunk {
  const tail=ast.body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("table")||["getfenv","setfenv","_G","rawset"].some(n=>globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owners.has(node))owners.set(node,b);
    else if(owners.get(node)!==b)owners.set(node,null);
  }
  const top=tail.values[0]!,b=top.kind==="identifier"?owners.get(top):undefined;
  const candidate=top.kind==="function-expr"?top:b&&!b.writes.length?b.declaration:undefined;
  if(!candidate||(candidate.kind!=="function-decl"&&candidate.kind!=="function-expr")||
    candidate.params.length<2||candidate.params.length>3||candidate.genericParams||
    candidate.isVararg||candidate.returnType&&candidate.returnType!=="number?")return ast;
  const fn=candidate,types=new Set<string>();
  let tableChanged=false;
  function fieldIsTable(e:Expression):boolean{
    const base=e.kind==="property"?e.object:e.kind==="index"?e.table:undefined;
    return base?.kind==="identifier"&&base.name==="table"&&!owners.has(base);
  }
  function scope(value:unknown):void{
    if(!value||typeof value!=="object")return;
    const n=value as Node;
    if(n.kind==="assign"&&n.targets.some(fieldIsTable)||
       n.kind==="compound-assign"&&fieldIsTable(n.target)||
       n.kind==="function-decl"&&!n.local&&/^table[.:]/.test(n.name))tableChanged=true;
    for(const [key,child] of Object.entries(value)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(key)){
        for(const t of Array.isArray(child)?child:[child])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      } else scope(child);
    }
  }
  scope(ast.body);
  if(types.has("T"))return ast;
  function formal(e:Expression):LexicalBinding|undefined{
    const own=e.kind==="identifier"?owners.get(e):undefined;
    return own&&own.scope===fn.body&&own.declaration===fn&&own.declarationIndex!==undefined&&
      !own.writes.length&&!own.captured?own:undefined;
  }
  function tested(test:Expression,index:LexicalBinding):Pair|undefined{
    if(test.kind!=="binary"||test.op!=="==")return;
    for(const [item,needle] of [[test.left,test.right],[test.right,test.left]] as const){
      if(item.kind!=="index"||owners.get(item.key)!==index)continue;
      const a=formal(item.table),v=formal(needle);
      if(a&&v&&a!==v)return [a,v];
    }
  }
  const returns:Extract<Statement,{kind:"return"}>[]=[];
  const parents=new Map<object,Node>();
  function scan(value:unknown,parent?:Node):void{
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach(e=>scan(e,parent));return;}
    const e=value as Node;
    if(e.kind==="function-decl"||e.kind==="function-expr")return;
    if(parent)parents.set(value,parent);
    if(e.kind==="return")returns.push(e);
    for(const child of Object.values(value))scan(child,typeof e.kind==="string"?e:parent);
  }
  scan(fn.body);
  let found:Pair|undefined;
  for(const ret of returns){
    if(ret.values.length>1)return ast;
    const value=ret.values[0];
    if(!value||value.kind==="literal"&&value.value===null)continue;
    let pair:Pair|undefined;
    if(value.kind==="call"&&!value.open&&!tableChanged&&value.callee.kind==="property"&&value.callee.name==="find"&&
      value.callee.object.kind==="identifier"&&value.callee.object.name==="table"&&!owners.has(value.callee.object)&&
      value.args.length>=2&&value.args.length<=3){
      const a=formal(value.args[0]!),v=formal(value.args[1]!);
      if(a&&v&&a!==v)pair=[a,v];
    }else if(value.kind==="identifier"){
      const index=owners.get(value),body=parents.get(ret),guard=body&&parents.get(body);
      if(index?.declaration.kind==="numeric-for"&&!index.writes.length&&!index.captured&&guard?.kind==="if"&&
         guard.consequent===(body as object)&&!guard.branches.length)pair=tested(guard.test,index);
    }
    if(!pair||found&&(found[0]!==pair[0]||found[1]!==pair[1]))return ast;
    found=pair;
  }
  if(!found)return ast;
  const [array,needle]=found;
  if(array.declarationIndex!==0||needle.declarationIndex!==1||fn.paramTypes?.[0]||fn.paramTypes?.[1])return ast;
  const declared=new Set([...globals,...bindings.map(b=>b.name),...types]);
  const params=fn.params.slice(), replacements=new Map<object,object>();
  for(const [i,name] of ["array","value"].entries()){
    const owner=found[i]!;
    if(!preserveCasing||declared.has(name)||nativeNames.has(owner.name)||types.has(owner.name)||globals.has(owner.name)||
       !/^(?:p|arg|a|b|items|list|data|value)\d*$/.test(owner.name)||
       owner.reads.some(r=>r.declarationRoot||owners.get(r.node)!==owner))continue;
    params[i]=name;
    for(const r of owner.reads)replacements.set(r.node,{...r.node,name});
  }
  if(replacements.size)replacements.set(fn.params,params);
  const typed=fn.paramTypes?.slice()??[];
  typed[0]="{ T }";typed[1]="any?";
  fn.genericParams=["T"];fn.paramTypes=typed;fn.returnType="number?";
  return replacements.size?replaceReferences(ast,replacements):ast;
}
