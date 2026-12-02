import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

/** A physical scalar-method fallback printed in both destinations remains
 * one native return. Retain the common continuation after the original arm
 * rather than printing a second clone of the effectful property/method. */
export function recoverNativeScalarGuardTails(ast:Chunk):Chunk{
  const refs=new Map<object,LexicalBinding|null>();
  for(const binding of analyzeBindings(ast.body).bindings)for(const r of binding.reads)
    refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==binding?null:binding);
  const unwrap=(e:Expression|undefined):Expression|undefined=>e?.kind==="paren"?e.expression:e;
  function tail(a:Statement|undefined,b:Statement|undefined):boolean{
    if(a?.kind!=="return"||b?.kind!=="return"||a.values.length!==1||b.values.length!==1)return false;
    const x=unwrap(a.values[0]),y=unwrap(b.values[0]);
    if(x?.kind!=="call"||y?.kind!=="call"||x.args.length!==1||y.args.length!==1||
       x.callee.kind!=="identifier"||y.callee.kind!=="identifier"||x.callee.name!==y.callee.name)return false;
    const p=x.nativeRestoredScalarGuard,q=y.nativeRestoredScalarGuard;
    if(!p||!q||p.ownerProtoId!==q.ownerProtoId||p.helperProtoId!==q.helperProtoId||p.firstPc!==q.firstPc||p.endPc!==q.endPc)return false;
    if(!refs.get(x.callee)||refs.get(x.callee)!==refs.get(y.callee))return false;
    const s=x.args[0]!,t=y.args[0]!;
    if(s.kind!=="property"||t.kind!=="property"||s.name!==t.name||
       s.object.kind!=="identifier"||t.object.kind!=="identifier")return false;
    return !!refs.get(s.object)&&refs.get(s.object)===refs.get(t.object);
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows:Statement[]=[];
    let changed=false;
    for(let i=0;i<b.statements.length;i++){
      const s=b.statements[i]!;
      if(s.kind==="if"&&!s.branches.length&&!s.alternate&&s.consequent.statements.length>=2&&
         tail(s.consequent.statements.at(-1),b.statements[i+1])){
        rows.push({...s,consequent:{...s.consequent,statements:s.consequent.statements.slice(0,-1)}});
        changed=true;
      }else rows.push(s);
    }
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
