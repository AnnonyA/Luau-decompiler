import {analyzeBindings,replaceReferences} from "../analysis/Bindings.js";
import type { BindingReader } from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";

/** A test entry taking one implicit harness context can expose that role
 * through its actual registration and assertion calls. */
export function recoverTestContextNames(ast:Chunk,nativeNames:ReadonlySet<string>, bindingEpoch: BindingReader = analyzeBindings):Chunk{
  const tail=ast.body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const fn=tail.values[0]!;
  if(fn.kind!=="function-expr"||fn.params.length!==1||fn.isVararg||
    !/^object\d*$/.test(fn.params[0]!)||nativeNames.has(fn.params[0]!))return ast;
  const {bindings,globals}=bindingEpoch(ast.body);
  if(globals.has("ctx")||globals.has(fn.params[0]!)||bindings.some(b=>b.name==="ctx"))return ast;
  const parameter=bindings.find(b=>b.scope===fn.body&&b.declaration===fn&&b.declarationIndex===0);
  if(!parameter||parameter.writes.length)return ast;
  const methods=new Map<object,Extract<Expression,{kind:"method-call"}>|null>();
  function walk(value:unknown):void {
    if(!value||typeof value!=="object")return;
    const n=value as Expression;
    if(n.kind==="method-call"){
      if(!methods.has(n.object))methods.set(n.object,n);
      else if(methods.get(n.object)!==n)methods.set(n.object,null);
    }
    for(const child of Object.values(value))walk(child);
  }
  walk(fn.body);
  let describes=false,tests=false,expects=false,hooks=false;
  for(const {node} of parameter.reads){
    const method=methods.get(node);
    if(!method)return ast;
    const [label,cb]=method.args;
    const registration=!method.open&&label?.kind==="literal"&&typeof label.value==="string"&&cb?.kind==="function-expr";
    if(method.name==="Describe"&&registration)describes=true;
    if(method.name==="Test"&&registration)tests=true;
    if(method.name==="Expect"&&method.args.length>0)expects=true;
    if((method.name==="BeforeEach"||method.name==="AfterEach")&&label?.kind==="function-expr")hooks=true;
  }
  if(!tests||!expects||(!describes&&!hooks))return ast;
  const replacements=new Map<object,object>([[fn.params,["ctx"]]]);
  for(const {node} of parameter.reads)replacements.set(node,{...node,name:"ctx"});
  return replaceReferences(ast,replacements);
}
