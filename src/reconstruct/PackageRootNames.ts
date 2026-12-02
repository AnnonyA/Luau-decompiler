import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression} from "../ast/Ast.js";

function property(node:Expression):{object:Expression;name:string}|undefined{
  if(node.kind==="property")return node;
  if(node.kind==="index"&&node.key.kind==="literal"&&typeof node.key.value==="string")
    return {object:node.table,name:node.key.value};
}

/** A stripped root handle used only to locate distinct dependencies is a
 * package namespace, not an arbitrary parent instance or object. */
export function recoverPackageRootNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk{
  if(!ast.body.statements.some(s=>s.kind==="local"&&s.names.length===1&&/^parent\d*$/.test(s.names[0]!)))return ast;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  if(globals.has("Package")||bindings.some(b=>b.name==="Package")||
    ["script","require"].some(name=>globalWrites.has(name))||["getfenv","setfenv","_G"].some(name=>globals.has(name)))return ast;
  const candidates=bindings.filter(b=>b.scope===ast.body&&b.declaration.kind==="local"&&
    b.declaration.names.length===1&&b.declaration.values.length===1&&/^parent\d*$/.test(b.name)&&
    !nativeNames.has(b.name)&&!globals.has(b.name)&&!b.writes.length&&b.reads.length>=2);
  if(!candidates.length)return ast;
  const owner=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    if(!owner.has(node))owner.set(node,b);
    else if(owner.get(node)!==b)owner.set(node,null);
  }
  const parents=new Map<object,Expression>(),ambiguous=new Set<object>(),types=new Set<string>();
  function walk(node:unknown,parent?:Expression):void{
    if(!node||typeof node!=="object")return;
    if(Array.isArray(node)){node.forEach(value=>walk(value,parent));return;}
    if(parent){
      if(parents.has(node)&&parents.get(node)!==parent)ambiguous.add(node);
      else parents.set(node,parent);
    }
    const n=node as Expression;
    for(const [key,value] of Object.entries(node)) {
      if(key==="types"||key==="paramTypes"||key==="returnType"){
        for(const t of Array.isArray(value)?value:[value])if(typeof t==="string")
          for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else walk(value,typeof n.kind==="string"?n:parent);
    }
  }
  walk(ast.body);
  for(const b of candidates){
    const decl=b.declaration;
    if(decl.kind!=="local"||types.has(b.name)||types.has("Package"))continue;
    let root=decl.values[0]!,levels=0;
    for(let depth=0;depth<5;depth++){
      const p=property(root);
      if(p?.name!=="Parent")break;
      root=p.object;
      levels++;
    }
    if(levels<2||levels>4||root.kind!=="identifier"||root.name!=="script"||owner.has(root))continue;
    const imports=new Set<string>();
    const all=b.reads.every(({node})=>{
      if(owner.get(node)!==b)return false;
      let expr:Expression=node;
      const path:string[]=[];
      for(let depth=0;depth<8&&!ambiguous.has(expr);depth++){
        const p=parents.get(expr);
        if(!p)return false;
        if(p.kind==="call"){
          if(!path.length||p.open||p.args.length!==1||p.args[0]!==expr||
             p.callee.kind!=="identifier"||p.callee.name!=="require"||owner.has(p.callee))return false;
          imports.add(JSON.stringify(path));
          return true;
        }
        const step=property(p);
        if(step?.object!==expr||step.name==="Parent")return false;
        path.push(step.name);
        expr=p;
      }
      return false;
    });
    if(!all||imports.size<2)continue;
    const replacements=new Map<object,object>([[decl.names,["Package"]]]);
    for(const {node} of b.reads)replacements.set(node,{...node,name:"Package"});
    return replaceReferences(ast,replacements);
  }
  return ast;
}
