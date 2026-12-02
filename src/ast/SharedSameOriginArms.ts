import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Block,Chunk,Expression,Statement} from "./Ast.js";
import {rewriteBlocks} from "./AstWalk.js";

type If=Extract<Statement,{kind:"if"}>;
type Local=Extract<Statement,{kind:"local"}>;

/** Factor a rendered branch only if both copies contain exact witnesses
 * from the same native region and all lexical reads resolve identically.
 * Matching source strings is not a substitute for matching value ownership. */
export function recoverSharedSameOriginArms(ast:Chunk):Chunk{
  let candidates=false;
  function candidate(s:Statement):s is If {
    return s.kind==="if"&&(s.branches.length>0||
      s.alternate?.statements.length===1&&s.alternate.statements[0]?.kind==="if");
  }
  rewriteBlocks(ast.body,b=>{candidates||=b.statements.some(candidate);return b;});
  if(!candidates)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding|null>();
  const declared=new Map<object,LexicalBinding>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)declared.set(b.declaration,b);
    for(const ref of [...b.reads,...b.writes])
      owners.set(ref.node,owners.has(ref.node)&&owners.get(ref.node)!==b?null:b);
  }
  let budget=90_000;
  function sameArm(left:Block,right:Block):boolean{
    if(left.statements.length!==right.statements.length||!left.statements.length||
       left.statements.length>18)return false;
    const paired=new Map<LexicalBinding,LexicalBinding>();
    let witness=false;
    const blocked=new Set(["generic-for","numeric-for","while","repeat","continue",
      "break","function-decl","function-expr","table","interp","vararg","unknown"]);
    function equal(a:unknown,b:unknown,depth=0):boolean{
      if(--budget<0||depth>24)return false;
      if(a===null||b===null||typeof a!=="object"||typeof b!=="object")return Object.is(a,b);
      if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&
        a.length===b.length&&a.every((x,i)=>equal(x,b[i],depth+1));
      const x=a as Record<string,unknown>,y=b as Record<string,unknown>;
      if(x.kind!==y.kind||typeof x.kind==="string"&&blocked.has(x.kind))return false;
      if(x.kind==="identifier"){
        const u=owners.get(a),v=owners.get(b);
        if(u===null||v===null||x.unresolvedRegisterOwner!==undefined||y.unresolvedRegisterOwner!==undefined)return false;
        if(!u||!v)return !u&&!v&&x.name===y.name;
        return (paired.get(u)??u)===v;
      }
      if(x.kind==="call"||x.kind==="method-call"){
        const p=x.evaluation as {pc?:number;ownerProtoId?:number}|undefined,q=y.evaluation as typeof p;
        if(p?.pc===undefined||q?.pc===undefined||p.ownerProtoId===undefined||
           p.pc!==q.pc||p.ownerProtoId!==q.ownerProtoId)return false;
        witness=true;
      }
      if(x.kind==="local"){
        const l=a as Local,r=b as Local,u=declared.get(a),v=declared.get(b);
        const p=l.definition,q=r.definition;
        if(!u||!v||u.captured||v.captured||u.writes.length||v.writes.length||
           l.names.length!==1||r.names.length!==1||l.values.length!==1||r.values.length!==1||
           !p||!q||p.pc!==q.pc||p.prototypeId!==q.prototypeId||p.register!==q.register||
           p.debugName!==q.debugName||!equal(l.values,r.values,depth+1)||
           !equal(l.types,r.types,depth+1)||!equal(l.debugDeclaration,r.debugDeclaration,depth+1))return false;
        paired.set(u,v);witness=true;return true;
      }
      const all=new Set([...Object.keys(x),...Object.keys(y)]);
      return [...all].every(k=>k==="kind"||equal(x[k],y[k],depth+1));
    }
    return equal(left,right)&&witness;
  }
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const statements=b.statements.map(s=>{
      if(budget<0||!candidate(s))return s;
      const lead=s.branches[0], nested=s.alternate?.statements[0];
      const chain=lead??(!s.branches.length&&s.alternate?.statements.length===1&&nested?.kind==="if"?
        {test:nested.test,body:nested.consequent}:undefined);
      if(!chain||!sameArm(s.consequent,chain.body))return s;
      const inner=lead?undefined:nested as If;
      const test:Expression={kind:"binary",op:"or",left:s.test,right:chain.test};
      changed=true;
      return {...s,test,branches:inner?inner.branches:s.branches.slice(1),alternate:inner?inner.alternate:s.alternate};
    });
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
