import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement,TableField} from "../ast/Ast.js";

type Handler=Extract<Statement,{kind:"function-decl"}>|Extract<Expression,{kind:"function-expr"}>;
const unwrap=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};
const fieldName=(f:TableField)=>f.list?undefined:
  f.name??(f.key?.kind==="literal"&&typeof f.key.value==="string"?f.key.value:undefined);
const field=(e:Expression)=>e.kind==="property"?{name:e.name,base:e.object}:
  e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string"?{name:e.key.value,base:e.table}:undefined;

/** Observer special-key apply handlers insert a real connection in the
 * caller's cleanup scope. Authenticate the observer record and the exact
 * formal/receiver/connection use, not the spelling of a module. */
export function recoverObserverScopeNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const records:Array<Extract<Statement,{kind:"local"}>>=[];
  const inserts:Array<Extract<Expression,{kind:"call"}>>=[];
  const types=new Set<string>();
  const todo:unknown[]=[ast.body];
  let fuel=100_000;
  while(todo.length){
    if(fuel--===0)return ast;
    const value=todo.pop();
    if(!value||typeof value!=="object")continue;
    const st=value as Statement,e=value as Expression;
    if(st.kind==="assign"||st.kind==="compound-assign"){
      const targets=st.kind==="assign"?st.targets:[st.target];
      if(targets.some(t=>{
        const base=field(t)?.base;
        return base?.kind==="identifier"&&base.name==="table";
      }))return ast;
    }
    if(st.kind==="local"&&st.names.length===1&&st.values.length===1&&st.values[0]?.kind==="table"){
      const fields=st.values[0].fields;
      const unique=(name:string,value:string)=>{
        const hits=fields.filter(f=>fieldName(f)===name);
        return hits.length===1&&hits[0]?.value.kind==="literal"&&hits[0].value.value===value;
      };
      if(unique("type","SpecialKey")&&unique("stage","observer"))records.push(st);
    }
    if(e.kind==="call"&&e.args.length===2&&field(unwrap(e.callee))?.name==="insert"&&
       e.args[0]?.kind==="identifier"&&unwrap(e.args[1]!).kind==="method-call")inserts.push(e);
    for(const [k,x] of Object.entries(value)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(x)?x:[x])if(typeof t==="string")
          for(const n of t.match(/[A-Za-z_]\w*/g)??[])types.add(n);
      }else todo.push(x);
    }
  }
  if(!records.length||!inserts.length||types.has("scope"))return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globalWrites.has("table")||globals.has("scope")||["getfenv","setfenv","_G"].some(g=>globals.has(g))||
    bindings.some(b=>b.name==="scope"))return ast;
  const owners=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===b?b:null);
  }
  const handlers=new Set<Handler>();
  for(const record of records){
    const t=record.values[0];
    if(t?.kind!=="table")continue;
    const member=t.fields.find(f=>fieldName(f)==="apply");
    if(member?.value.kind==="function-expr") handlers.add(member.value);
    const binding=bindings.find(b=>b.declaration===record);
    if(!binding||binding.writes.length)continue;
    for(const read of binding.reads){
      const s=read.statement;
      if(s.kind==="function-decl"&&read.declarationRoot&&s.name===binding.name+".apply")handlers.add(s);
      if(s.kind!=="assign"||s.targets.length!==1||s.values.length!==1)continue;
      const target=field(s.targets[0]!);
      if(target?.name!=="apply"||target.base!==read.node)continue;
      const rhs=s.values[0]!;
      if(rhs.kind==="function-expr"){handlers.add(rhs);continue;}
      const f=owners.get(rhs);
      if(!f||f.writes.length||f.reads.length!==1)continue;
      if(f.declaration.kind==="function-decl"&&f.declaration.local)handlers.add(f.declaration);
      if(f.declaration.kind==="local"&&f.declaration.values[f.declarationIndex??-1]?.kind==="function-expr")
        handlers.add(f.declaration.values[f.declarationIndex!] as Handler);
    }
  }
  const names=new Set<LexicalBinding>();
  for(const insert of inserts){
    const t=field(unwrap(insert.callee));
    if(t?.base.kind!=="identifier"||t.base.name!=="table"||owners.has(t.base))continue;
    const connection=unwrap(insert.args[1]!);
    const b=owners.get(insert.args[0]!);
    if(connection.kind!=="method-call"||connection.name!=="Connect"||connection.args.length!==1||
      !b||b.declarationIndex!==1||b.captured||b.writes.length||!/^list\d*$/.test(b.name)||nativeNames.has(b.name)||
      types.has(b.name)||globals.has(b.name)||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const fn=b.declaration;
    if((fn.kind!=="function-decl"&&fn.kind!=="function-expr")||b.scope!==fn.body||fn.params.length!==4||
      fn.isVararg||!handlers.has(fn))continue;
    names.add(b);
  }
  const changes=new Map<object,object>();
  for(const binding of names){
    const fn=binding.declaration as Handler;
    const params=fn.params.slice(); params[1]="scope";
    changes.set(fn.params,params);
    for(const {node} of binding.reads)changes.set(node,{...node,name:"scope"});
  }
  return changes.size?replaceReferences(ast,changes):ast;
}
