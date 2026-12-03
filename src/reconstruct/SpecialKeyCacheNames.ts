import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";

const role=(e:Expression|undefined)=>e?.kind==="literal"?e.value:undefined;

/** A tagged key constructed on a private cache miss is a key, not the
 * lookup's index. Require the same immutable cache and index bindings on
 * both sides of the miss, and the exact key flowing to store and return. */
export function recoverSpecialKeyCacheNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const exit=ast.body.statements.at(-1);
  if(exit?.kind!=="return"||exit.values.length!==1)return ast;
  const b=analyzeBindings(ast.body),owners=new Map<object,LexicalBinding|null>();
  if(["getfenv","setfenv","_G","key","keyCache"].some(n=>b.globals.has(n)||b.bindings.some(x=>x.name===n)))return ast;
  const typeNames=new Set<string>(),stack:unknown[]=[ast.body];
  for(let fuel=95000;stack.length;fuel--){
    if(fuel<=0)return ast;
    const node=stack.pop();if(!node||typeof node!=="object")continue;
    for(const [k,v] of Object.entries(node)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(v)?v:[v])if(typeof t==="string")
          for(const n of t.match(/[A-Za-z_]\w*/g)??[])typeNames.add(n);
      }else stack.push(v);
    }
  }
  if(typeNames.has("key")||typeNames.has("keyCache"))return ast;
  for(const binding of b.bindings)for(const {node} of [...binding.reads,...binding.writes]){
    const old=owners.get(node);owners.set(node,old===undefined||old===binding?binding:null);
  }
  const out=exit.values[0]!,binding=owners.get(out);
  const fn=out.kind==="function-expr"?out:binding&&!binding.writes.length?binding.declaration:undefined;
  if(fn?.kind!=="function-decl"&&fn?.kind!=="function-expr")return ast;
  const [decl,miss,ret]=fn.body.statements;
  if(fn.body.statements.length!==3||decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1||
      decl.types?.some(Boolean)||decl.definition?.debugName||decl.debugDeclaration||
      miss?.kind!=="if"||miss.alternate||miss.branches.length||ret?.kind!=="return"||ret.values.length!==1)return ast;
  const lookup=decl.values[0], test=miss.test, returnValue=ret.values[0]!;
  const key=owners.get(returnValue);
  if(!key||key.declaration!==decl||!/^result\d*$/.test(key.name)||key.reads.length!==3||key.writes.length!==1||
      key.captured||nativeNames.has(key.name)||typeNames.has(key.name)||b.globals.has(key.name)||
      test.kind!=="binary"||test.op!=="=="||owners.get(test.left)!==key||role(test.right)!==null||
      lookup?.kind!=="index"||lookup.table.kind!=="identifier"||lookup.key.kind!=="identifier")return ast;
  const index=owners.get(lookup.key),cache=owners.get(lookup.table);
  if(!cache||cache.scope!==ast.body||cache.writes.length||cache.reads.length!==2||
    !index||index.declaration!==fn||index.writes.length)return ast;
  const cacheDecl=cache.declaration;
  if(cacheDecl.kind!=="local"||cacheDecl.names.length!==1||cacheDecl.values.length!==1||
    cacheDecl.values[0]?.kind!=="table"||cacheDecl.values[0].fields.length!==0)return ast;
  const fresh=miss.consequent.statements[0], store=miss.consequent.statements.at(-1);
  const set=key.writes[0]!.statement;
  if(fresh?.kind!=="local"||fresh.names.length!==1||fresh.values[0]?.kind!=="table"||fresh.values.length!==1||
      miss.consequent.statements.at(-2)!==set||set.kind!=="assign"||set.targets.length!==1||set.values.length!==1||
      owners.get(set.targets[0]!)!==key||store?.kind!=="assign"||store.targets.length!==1||store.values.length!==1||
      owners.get(store.values[0]!)!==key)return ast;
  const cell=store.targets[0]!,freshOwner=owners.get(set.values[0]!);
  if(cell.kind!=="index"||owners.get(cell.table)!==cache||owners.get(cell.key)!==index||
      !freshOwner||freshOwner.declaration!==fresh||freshOwner.writes.length)return ast;
  const fields=fresh.values[0].fields.map(f=>({name:f.name??role(f.key),value:f.value}));
  const tag=fields.filter(f=>f.name==="type"), kind=fields.filter(f=>f.name==="kind"),
    stage=fields.filter(f=>f.name==="stage");
  if(tag.length!==1||role(tag[0]!.value)!=="SpecialKey"||kind.length!==1||typeof role(kind[0]!.value)!=="string"||
    stage.length!==1||typeof role(stage[0]!.value)!=="string"||fields.some(f=>typeof f.name!=="string"))return ast;
  const apply=freshOwner.reads.some(r=>r.declarationRoot&&r.statement.kind==="function-decl"&&
    !r.statement.local&&r.statement.name===freshOwner.name+".apply");
  if(!apply)return ast;
  const replacements=new Map<object,object>();
  const rename=(v:LexicalBinding,newName:string)=>{
    if(v.declaration.kind!=="local"||v.reads.some(r=>r.declarationRoot||owners.get(r.node)!==v))return;
    replacements.set(v.declaration.names,[newName]);
    for(const r of [...v.reads,...v.writes])replacements.set(r.node,{...r.node,name:newName});
  };
  rename(key,"key");
  if(/^map\d*$/.test(cache.name)&&!b.globals.has(cache.name)&&!typeNames.has(cache.name)&&!nativeNames.has(cache.name)&&
    !cacheDecl.debugDeclaration&&!cacheDecl.definition?.debugName&&!cacheDecl.types?.some(Boolean))rename(cache,"keyCache");
  return replacements.size?replaceReferences(ast,replacements):ast;
}
