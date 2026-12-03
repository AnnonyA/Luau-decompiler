import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

const unwrap=(expr:Expression):Expression=>{while(expr.kind==="paren")expr=expr.expression;return expr;};
type NameUse=Extract<Statement,{kind:"function-decl"}>;

/** Give a stripped private prototype a descriptive class role when the
 * exported constructor returns a new object with its method dispatch, and
 * actual receiver methods are attached to that exact lexical prototype. */
export function recoverPrototypeClassNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(!globals.has("setmetatable")||globals.has("class")||bindings.some(b=>b.name==="class")||
    globalWrites.has("setmetatable")||globalWrites.has("table")||
    ["getfenv","setfenv","_G"].some(name=>globals.has(name)))return ast;
  const options=bindings.filter(b=>{
    const d=b.declaration;
    return b.scope===ast.body&&d.kind==="local"&&d.names.length===1&&d.values.length===1&&
      !d.debugDeclaration&&!d.definition?.debugName&&!b.writes.length&&
      /^data\d*$/.test(b.name)&&!nativeNames.has(b.name)&&!globals.has(b.name)&&
      d.values[0]?.kind==="table"&&b.reads.some(r=>r.declarationRoot);
  });
  if(!options.length)return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===b?b:null);
  }
  const types=new Set<string>();
  const stack:unknown[]=[ast.body];
  let fuel=100_000;
  while(stack.length){
    if(fuel--===0)return ast;
    const node=stack.pop();
    if(!node||typeof node!=="object")continue;
    const s=node as Statement;
    const targets=s.kind==="assign"?s.targets:s.kind==="compound-assign"?[s.target]:[];
    if(targets.some(t=>{
      const base=t.kind==="property"?t.object:t.kind==="index"?t.table:undefined;
      return base?.kind==="identifier"&&base.name==="table"&&!owners.has(base);
    }))return ast;
    for(const [key,value] of Object.entries(node)){
      if(["types","paramTypes","returnType","genericParams","varargType"].includes(key)){
        for(const text of Array.isArray(value)?value:[value])if(typeof text==="string")
          for(const name of text.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else stack.push(value);
    }
  }
  if(types.has("class"))return ast;
  const rootReturn=ast.body.statements.at(-1);
  if(rootReturn?.kind!=="return"||rootReturn.values.length!==1)return ast;
  const value=unwrap(rootReturn.values[0]!);
  const named=owners.get(value),fn=value.kind==="function-expr"?value:named&&!named.writes.length?named.declaration:undefined;
  if(fn?.kind!=="function-decl"&&fn?.kind!=="function-expr")return ast;
  const ret=fn.body.statements.at(-1);
  if(ret?.kind!=="return"||ret.values.length!==1)return ast;
  const resolve=(initial:Expression):Expression|undefined=>{
    let expr=unwrap(initial);
    for(let limit=8;limit>0;limit--){
      if(expr.kind!=="identifier")return expr;
      const b=owners.get(expr);
      if(!b)return owners.has(expr)?undefined:expr;
      const d=b.declaration;
      if(b.writes.length||d.kind!=="local"||d.names.length!==1||d.values.length!==1)return;
      expr=unwrap(d.values[0]!);
    }
  };
  const make=resolve(ret.values[0]!);
  if(make?.kind!=="call"||make.args.length!==2||make.open)return ast;
  const callee=resolve(make.callee);
  if(callee?.kind!=="identifier"||callee.name!=="setmetatable"||owners.has(callee)||
    resolve(make.args[0]!)?.kind!=="table")return ast;
  let meta=resolve(make.args[1]!);
  if(meta?.kind==="call"&&meta.args.length===1&&!meta.open){
    const freeze=resolve(meta.callee);
    if(freeze?.kind==="property"&&freeze.name==="freeze"&&freeze.object.kind==="identifier"&&
      freeze.object.name==="table"&&!owners.has(freeze.object))meta=resolve(meta.args[0]!);
  }
  if(meta?.kind!=="table")return ast;
  const dispatch=meta.fields.filter(f=>(f.name??(f.key?.kind==="literal"?f.key.value:undefined))==="__index");
  if(dispatch.length!==1||dispatch[0]!.value.kind!=="identifier")return ast;
  const cls=owners.get(dispatch[0]!.value);
  if(!cls||!options.includes(cls)||types.has(cls.name))return ast;
  const d=cls.declaration;
  if(d.kind!=="local")return ast;
  const replacements=new Map<object,object>([[d.names,["class"]]]);
  let receiverMethods=0;
  const methods=new Map<NameUse,string>();
  for(const r of cls.reads){
    if(!r.declarationRoot){
      if(owners.get(r.node)!==cls)return ast;
      replacements.set(r.node,{...r.node,name:"class"});
      continue;
    }
    const method=r.statement as NameUse;
    if(method.kind!=="function-decl"||method.local||r.scope!==cls.scope||
      !(method.name.startsWith(cls.name+".")||method.name.startsWith(cls.name+":")))return ast;
    if(method.name.startsWith(cls.name+":"))receiverMethods++;
    methods.set(method,"class"+method.name.slice(cls.name.length));
  }
  if(!receiverMethods)return ast;
  // A replaced declaration node must also contain the renamed capture reads
  // in its body; replaceReferences does not revisit a replacement.
  for(const [method,name] of methods)replacements.set(method,{...method,name,body:replaceReferences(method.body,replacements)});
  return replaceReferences(ast,replacements);
}
