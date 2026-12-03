import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";
import {isValidIdentifier} from "./Naming.js";

const peel=(x:Expression):Expression=>{while(x.kind==="paren")x=x.expression;return x;};

/** A private returned newproxy can retain the public name independently
 * in the exact strict-table contract and its own display callback. The
 * contract applies to the table installed in that proxy's metatable. */
export function restoreNativeProxyContractName(ast:Chunk):Chunk {
  const body=ast.body, end=body.statements.at(-1);
  if(end?.kind!=="return"||end.values.length!==1||
     end.values[0]?.kind!=="identifier"||!/^proxy\d*$/.test(end.values[0].name))return ast;
  const baseline=analyzeBindings(body), owners=new Map<object,LexicalBinding|null>();
  for(const b of baseline.bindings)for(const r of [...b.reads,...b.writes]){
    const old=owners.get(r.node);
    owners.set(r.node,old===undefined||old===b?b:null);
  }
  const global=(node:Expression,name:string)=>{
    const n=peel(node);
    return n.kind==="identifier"&&n.name===name&&!owners.has(n)&&!baseline.globalWrites.has(name);
  };
  if(["getfenv","setfenv","_G"].some(name=>baseline.globals.has(name)))return ast;
  const target=owners.get(end.values[0]),decl=target?.declaration;
  if(!target||target.scope!==body||target.writes.length||target.reads.some(r=>r.declarationRoot||owners.get(r.node)!==target)||
     decl?.kind!=="local"||decl.debugDeclaration||decl.definition?.debugName||decl.names.length!==1||decl.values.length!==1)return ast;
  const make=peel(decl.values[0]!);
  if(make.kind!=="call"||!make.evaluation||make.open||make.args.length!==1||
    !global(make.callee,"newproxy")||make.args[0]?.kind!=="literal"||make.args[0].value!==true)return ast;
  const scopes:{map?:LexicalBinding;display?:string;mapPosition?:number;displayPosition?:number}={};
  let label:string|undefined;
  for(const [position,statement] of body.statements.entries()){
    if(statement.kind==="assign"&&statement.targets.length===1&&statement.values.length===1){
      const lhs=peel(statement.targets[0]!),value=peel(statement.values[0]!);
      if(lhs.kind!=="property"||(lhs.name!=="__index"&&lhs.name!=="__tostring"))continue;
      const mt=peel(lhs.object);
      if(mt.kind!=="call"||!mt.evaluation||mt.open||mt.args.length!==1||
        !global(mt.callee,"getmetatable")||owners.get(peel(mt.args[0]!))!==target)continue;
      if(lhs.name==="__index"){
        const map=owners.get(value);
        if(scopes.map||!map||map.scope!==body||map.writes.length)return ast;
        scopes.map=map;scopes.mapPosition=position;
      }else{
        if(scopes.display||value.kind!=="function-expr"||!value.creationSite||value.params.length||
          value.body.statements.length!==1)return ast;
        const returned=value.body.statements[0];
        if(returned?.kind!=="return"||returned.values.length!==1||
          returned.values[0]?.kind!=="literal"||typeof returned.values[0].value!=="string")return ast;
        scopes.display=returned.values[0].value;scopes.displayPosition=position;
      }
    }else if(statement.kind==="expression-stmt"){
      const call=peel(statement.expression);
      if(call.kind!=="call"||call.open||call.args.length!==2||!call.evaluation||!scopes.map||
        position<=(scopes.mapPosition??-1)||position<=(scopes.displayPosition??-1)||
        owners.get(peel(call.args[0]!))!==scopes.map)continue;
      const importDecl=owners.get(peel(call.callee))?.declaration;
      if(importDecl?.kind!=="local"||importDecl.values.length!==1||importDecl.names.length!==1)continue;
      const bound=owners.get(peel(call.callee)),load=peel(importDecl.values[0]!);
      if(bound?.writes.length||load.kind!=="call"||load.open||load.args.length!==1||!global(load.callee,"require"))continue;
      const file=peel(load.args[0]!);
      if(file.kind!=="property"||file.name!=="strict")continue;
      const parent=peel(file.object);
      if(parent.kind!=="property"||parent.name!=="Parent"||!global(parent.object,"script"))continue;
      const contract=peel(call.args[1]!);
      if(label||contract.kind!=="literal"||typeof contract.value!=="string"||!isValidIdentifier(contract.value)||
        !/^[A-Z][A-Za-z0-9]{2,40}$/.test(contract.value))return ast;
      label=contract.value;
    }
  }
  if(!label||!scopes.map||!scopes.display||!scopes.display.endsWith(label)||
    label===target.name||baseline.globals.has(label))return ast;
  const pending:unknown[]=[body],visited=new Set<object>();
  let budget=60000;
  const affected=new Set([label,target.name]);
  while(pending.length&&budget-->0){
    const x=pending.pop();
    if(!x||typeof x!=="object"||visited.has(x))continue;
    visited.add(x);
    for(const [k,v] of Object.entries(x)){
      if(["types","genericParams","paramTypes","returnType","varargType"].includes(k)){
        for(const text of Array.isArray(v)?v:[v])if(typeof text==="string"&&
          (text.match(/[A-Za-z_]\w*/g)??[]).some(name=>affected.has(name)))return ast;
      }else pending.push(v);
    }
  }
  if(pending.length)return ast;
  const key=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const rename=(n:string)=>{decl.names[0]=n;for(const r of target.reads)r.node.name=n;};
  rename(label);
  const after=analyzeBindings(body);
  if(after.globals.size!==baseline.globals.size||[...baseline.globals].some(x=>!after.globals.has(x))||
    after.bindings.length!==baseline.bindings.length||baseline.bindings.some((a,i)=>{
      const b=after.bindings[i]!;
      return a.scope!==b.scope||a.declaration!==b.declaration||a.declarationIndex!==b.declarationIndex||
        a.captured!==b.captured||a.reads.length!==b.reads.length||a.writes.length!==b.writes.length||
        a.reads.some((r,j)=>key(r)!==key(b.reads[j]!))||a.writes.some((r,j)=>key(r)!==key(b.writes[j]!));
    }))rename(target.name);
  return ast;
}
