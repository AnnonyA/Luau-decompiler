import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

const lifecycle=new Set(["init","render","didMount","didUpdate","willUnmount","shouldUpdate","getDerivedStateFromProps"]);
const field=(e:Expression)=>e.kind==="property"?{base:e.object,key:e.name}:
  e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string"?{base:e.table,key:e.key.value}:undefined;

/** Named component constructors retain a class label as a real operand.
 * Use it only for a component imported from a relative module and whose
 * result is observed in the component protocol; never change any calls. */
export function recoverComponentLiteralNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const types=new Set<string>(), methodWrites=new Map<object,string>(), elements:Extract<Expression,{kind:"call"}>[]=[];
  const work:unknown[]=[ast.body];
  let fuel=95_000,seen=false;
  while(work.length){
    if(fuel--===0)return ast;
    const item=work.pop();if(!item||typeof item!=="object")continue;
    const expr=item as Expression;
    if(expr.kind==="method-call"&&expr.name==="extend"&&expr.args.length===1)seen=true;
    if(expr.kind==="call"&&expr.args[0]?.kind==="identifier")elements.push(expr);
    const stmt=item as Statement;
    if(stmt.kind==="assign")
      for(const target of stmt.targets){const f=field(target);if(f)methodWrites.set(f.base,f.key);}
    for(const [key,value] of Object.entries(item)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(key)){
        for(const t of Array.isArray(value)?value:[value])
          if(typeof t==="string")for(const name of t.match(/[A-Za-z_]\w*/g)??[])types.add(name);
      }else work.push(value);
    }
  }
  if(!seen)return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.globalWrites.has("require")||baseline.globalWrites.has("script")||
      ["getfenv","setfenv","_G"].some(n=>baseline.globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const binding of baseline.bindings)for(const {node} of [...binding.reads,...binding.writes]){
    const prev=owners.get(node);owners.set(node,prev===undefined||prev===binding?binding:null);
  }
  const initializer=(b:LexicalBinding|null|undefined)=>b?.declaration.kind==="local"&&b.declaration.names.length===1&&
    b.declaration.values.length===1&&!b.writes.length?b.declaration.values[0]:undefined;
  const relativeImport=(binding:LexicalBinding|null|undefined,accepted:ReadonlySet<string>)=>{
    const call=initializer(binding);
    if(call?.kind!=="call"||call.open||call.args.length!==1||
        call.callee.kind!=="identifier"||call.callee.name!=="require"||owners.has(call.callee))return false;
    const target=field(call.args[0]!);if(!target||!accepted.has(target.key))return false;
    let current=target.base;
    for(let depth=0;depth<8;depth++){
      const level=field(current);
      if(!level||level.key!=="Parent")return depth>0&&current.kind==="identifier"&&current.name==="script"&&!owners.has(current);
      current=level.base;
    }
    return false;
  };
  const componentNames=new Set(["Component","PureComponent"]), elementNames=new Set(["createElement"]);
  const elementClasses=new Set(elements.filter(c=>!c.open&&relativeImport(owners.get(c.callee),elementNames)).map(c=>owners.get(c.args[0]!)));
  const ref=(r:Reference)=>r.declarationRoot?r.statement:r.node;
  const equivalent=()=>{
    const next=analyzeBindings(ast.body);
    return next.globals.size===baseline.globals.size&&[...next.globals].every(g=>baseline.globals.has(g))&&
      next.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=next.bindings[i]!;
        return a.declaration===b.declaration&&a.scope===b.scope&&a.declarationIndex===b.declarationIndex&&a.captured===b.captured&&
          a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,j)=>ref(r)===ref(b.reads[j]!))&&a.writes.every((r,j)=>ref(r)===ref(b.writes[j]!));
      });
  };
  let budget=64;
  for(const b of baseline.bindings){
    const d=b.declaration,ctor=initializer(b);
    if(d.kind!=="local"||d.debugDeclaration||d.definition?.debugName||d.types?.some(Boolean)||
      !/^extend\d*$/.test(b.name)||nativeNames.has(b.name)||types.has(b.name)||baseline.globals.has(b.name)||
      ctor?.kind!=="method-call"||!ctor.evaluation||ctor.open||ctor.name!=="extend"||ctor.args.length!==1||
      !relativeImport(owners.get(ctor.object),componentNames))continue;
    const label=ctor.args[0];
    if(label?.kind!=="literal"||typeof label.value!=="string"||!(/^[A-Z][A-Za-z0-9_]{0,63}$/).test(label.value)||
      types.has(label.value)||nativeNames.has(label.value)||baseline.globals.has(label.value))continue;
    let proof=elementClasses.has(b),valid=true;
    const roots=new Map<Extract<Statement,{kind:"function-decl"}>,string>();
    for(const r of b.reads){
      if(r.declarationRoot){
        const stmt=r.statement;
        if(stmt.kind!=="function-decl"||stmt.local||!stmt.name.startsWith(b.name+".")&&!stmt.name.startsWith(b.name+":")){valid=false;break;}
        const tail=stmt.name.slice(b.name.length);
        if(lifecycle.has(tail.slice(1)))proof=true;
        roots.set(stmt,tail);
      }else if(owners.get(r.node)!==b){valid=false;break;}
      else if(lifecycle.has(methodWrites.get(r.node)??""))proof=true;
    }
    if(!valid||!proof||budget--<=0)continue;
    const rename=(name:string)=>{
      d.names[0]=name;
      for(const r of b.reads)if(!r.declarationRoot)r.node.name=name;
      for(const [root,tail] of roots)root.name=name+tail;
    };
    rename(label.value);if(!equivalent())rename(b.name);
  }
  return ast;
}
