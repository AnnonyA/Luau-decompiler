import {analyzeBindings,type LexicalBinding,type Reference} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";

type Access=Extract<Expression,{kind:"property"|"index"}>;
type Call=Extract<Expression,{kind:"call"}>;
const field=(e:Expression)=>e.kind==="property"?{base:e.object,key:e.name}:
  e.kind==="index"&&e.key.kind==="literal"&&typeof e.key.value==="string"?{base:e.table,key:e.key.value}:undefined;
const plain=(e:Expression)=>{while(e.kind==="paren")e=e.expression;return e;};
const shape=new Set(["context","children","hostParent","currentElement","instance"]);

/** The output of mountVirtualNode is a node, not the mount function.
 * Require a locally imported reconciler factory and independent node
 * use before assigning the stripped value a descriptive role. */
export function recoverReconcilerNodeNames(ast:Chunk,nativeNames:ReadonlySet<string>):Chunk {
  const accesses:Access[]=[],consumers:Call[]=[];
  const types=new Set<string>(),stack:unknown[]=[ast.body];
  let fuel=95_000;
  while(stack.length){
    if(fuel--===0)return ast;
    const v=stack.pop();if(!v||typeof v!=="object")continue;
    const e=v as Expression;
    if((e.kind==="property"||e.kind==="index")&&shape.has(field(e)?.key??""))accesses.push(e);
    if(e.kind==="call"&&e.args[0]?.kind==="identifier"){
      const key=field(plain(e.callee))?.key;
      if(key==="unmountVirtualNode"||key==="updateVirtualNode")consumers.push(e);
    }
    for(const [k,x] of Object.entries(v)){
      if(["types","paramTypes","returnType","varargType","genericParams"].includes(k)){
        for(const t of Array.isArray(x)?x:[x])if(typeof t==="string")
          for(const n of t.match(/[A-Za-z_]\w*/g)??[])types.add(n);
      }else stack.push(x);
    }
  }
  if(!accesses.length&&!consumers.length||types.has("node"))return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.globalWrites.has("require")||["node","getfenv","setfenv","_G"].some(n=>baseline.globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);owners.set(node,old===undefined||old===b?b:null);
  }
  const init=(b:LexicalBinding|null|undefined)=>b?.declaration.kind==="local"&&b.declaration.names.length===1&&
     b.declaration.values.length===1&&!b.writes.length ? plain(b.declaration.values[0]!) : undefined;
  const create=(b:LexicalBinding|null|undefined)=>{
    const ctor=init(b);
    if(ctor?.kind!=="call"||ctor.args.length!==1)return false;
    const r=init(owners.get(plain(ctor.callee)));
    const c=r?.kind==="call"?plain(r.callee):undefined;
    if(r?.kind!=="call"||c?.kind!=="identifier"||c.name!=="require"||owners.has(c)||r.args.length!==1)return false;
    const target=field(plain(r.args[0]!));
    if(target?.key!=="createReconciler")return false;
    let root=target.base;
    for(let n=0;n<8;n++){
      if(root.kind==="identifier")return root.name==="script"&&!owners.has(root);
      const step=field(root);
      if(step?.key!=="Parent")return false;
      root=step.base;
    }
    return false;
  };
  const nodeReads=new Set(accesses.map(e=>owners.get(field(e)!.base)));
  const sameReceiver=new Map<LexicalBinding,Set<LexicalBinding>>();
  for(const call of consumers){
    const argument=owners.get(call.args[0]!), receiver=owners.get(field(plain(call.callee))!.base);
    if(!argument||!receiver)continue;
    const set=sameReceiver.get(argument)??new Set<LexicalBinding>();set.add(receiver);sameReceiver.set(argument,set);
  }
  const ref=(x:Reference)=>x.declarationRoot?x.statement:x.node;
  const equivalent=()=>{
    const current=analyzeBindings(ast.body);
    return current.globals.size===baseline.globals.size&&[...current.globals].every(g=>baseline.globals.has(g))&&
      current.bindings.length===baseline.bindings.length&&baseline.bindings.every((a,i)=>{
        const b=current.bindings[i]!;
        return a.declaration===b.declaration&&a.declarationIndex===b.declarationIndex&&a.scope===b.scope&&
          a.captured===b.captured&&a.reads.length===b.reads.length&&a.writes.length===b.writes.length&&
          a.reads.every((r,k)=>ref(r)===ref(b.reads[k]!))&&a.writes.every((r,k)=>ref(r)===ref(b.writes[k]!));
      });
  };
  let budget=64;
  for(const b of baseline.bindings){
    const decl=b.declaration,call=init(b);
    if(decl.kind!=="local"||decl.definition?.debugName||decl.debugDeclaration||
      decl.types?.some(Boolean)||call?.kind!=="call"||!call.evaluation||call.args.length<3||
      !/^mountVirtualNode\d*$/.test(b.name)||nativeNames.has(b.name)||types.has(b.name)||baseline.globals.has(b.name)||
      b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    const member=field(plain(call.callee));
    const receiver=member&&owners.get(member.base);
    if(member?.key!=="mountVirtualNode"||!receiver||!create(receiver)||
       !nodeReads.has(b)&&!sameReceiver.get(b)?.has(receiver)||budget--<=0)continue;
    const rename=(x:string)=>{decl.names[0]=x;for(const r of b.reads)r.node.name=x;};
    rename("node");if(!equivalent())rename(b.name);
  }
  return ast;
}
