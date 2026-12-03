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
  if(!accesses.length&&!consumers.length)return ast;
  const baseline=analyzeBindings(ast.body);
  if(baseline.globalWrites.has("require")||baseline.globalWrites.has("script")||["getfenv","setfenv","_G"].some(n=>baseline.globals.has(n)))return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of baseline.bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);owners.set(node,old===undefined||old===b?b:null);
  }
  const init=(b:LexicalBinding|null|undefined)=>b?.declaration.kind==="local"&&b.declaration.names.length===1&&
     b.declaration.values.length===1&&!b.writes.length ? plain(b.declaration.values[0]!) : undefined;
  const required=(b:LexicalBinding|null|undefined,key:string)=>{
    const r=init(b);
    const c=r?.kind==="call"?plain(r.callee):undefined;
    if(r?.kind!=="call"||c?.kind!=="identifier"||c.name!=="require"||owners.has(c)||r.args.length!==1)return false;
    const target=field(plain(r.args[0]!));
    if(target?.key!==key)return false;
    let root=target.base;
    for(let n=0;n<8;n++){
      if(root.kind==="identifier")return root.name==="script"&&!owners.has(root);
      const step=field(root);
      if(step?.key!=="Parent")return false;
      root=step.base;
    }
    return false;
  };
  const create=(b:LexicalBinding|null|undefined)=>{
    const ctor=init(b);
    return ctor?.kind==="call"&&ctor.args.length===1&&required(owners.get(plain(ctor.callee)),"createReconciler");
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
    if(types.has("node")||baseline.globals.has("node")||decl.kind!=="local"||decl.definition?.debugName||decl.debugDeclaration||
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
  // Distinguish the next element submitted to an update from the actual
  // element used to mount that same node. A property name alone does not
  // identify either role or the module providing the element constructor.
  if(!types.has("newElement")&&!baseline.globals.has("newElement")&&!nativeNames.has("newElement")){
    const done=new Set<LexicalBinding>();
    for(const update of consumers){
      const method=field(plain(update.callee))!;
      if(method.key!=="updateVirtualNode"||update.open||update.args.length!==2||!update.evaluation)continue;
      const instance=owners.get(update.args[0]!), value=owners.get(update.args[1]!), receiver=owners.get(method.base);
      const current=init(value), mount=init(instance);
      if(!value||!instance||!receiver||!create(receiver)||done.has(value)||
        current?.kind!=="call"||mount?.kind!=="call"||mount.args.length<3||
        !current.evaluation||!mount.evaluation||current.evaluation.ownerProtoId!==mount.evaluation.ownerProtoId||
        current.evaluation.ownerProtoId!==update.evaluation.ownerProtoId||
        !(mount.evaluation.pc<current.evaluation.pc&&current.evaluation.pc<update.evaluation.pc))continue;
      const member=field(plain(mount.callee)), prior=owners.get(mount.args[0]!);
      const original=init(prior), builder=owners.get(plain(current.callee));
      if(member?.key!=="mountVirtualNode"||owners.get(member.base)!==receiver||prior===value||
        original?.kind!=="call"||owners.get(plain(original.callee))!==builder||!required(builder,"createElement")||
        value.scope!==instance.scope||value.declaration.kind!=="local"||value.declaration.types?.some(Boolean)||
        value.declaration.definition?.debugName||value.declaration.debugDeclaration||
        !/^element\d*$/.test(value.name)||nativeNames.has(value.name)||types.has(value.name)||baseline.globals.has(value.name)||
        value.reads.some(r=>r.declarationRoot||owners.get(r.node)!==value)||budget--<=0)continue;
      const d=value.declaration;
      const rename=(name:string)=>{d.names[0]=name;for(const r of value.reads)r.node.name=name;};
      rename("newElement");
      if(!equivalent())rename(value.name);
      else done.add(value);
    }
  }
  return ast;
}
