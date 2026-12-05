import {analyzeBindings} from '../analysis/Bindings.js';
import {ident,type CallExpression,type Chunk,type Expression,type Statement} from '../ast/Ast.js';
import {rewriteBlocks} from '../ast/AstWalk.js';
import {analyzeCallBoundaries} from '../print/CallBoundaries.js';

/** Keep the original activation as a single barrier on a private local,
 * rather than guarding each of its existing protected calls. Luau's
 * value-tracking pass treats an explicit write as a non-inlineable binding
 * even if the emitted move is a self-copy. The function literal is untouched.
 *
 * Captured bindings are never eligible: making one writable can replace a
 * VAL capture with REF and change the VM's shared-closure identities.
 * Nor do we change a binding if any existing use is unprotected or escapes. */
export function consolidatePrivateCallFences(ast:Chunk):Chunk {
  const byRead=new Map<Expression,CallExpression>();
  const ambiguous=new Set<Expression>(), functions=new Map<object,number>();
  const work:unknown[]=[ast.body];
  let budget=240_000;
  while(work.length){
    if(--budget<0)return ast;
    const v=work.pop();
    if(!v||typeof v!=='object')continue;
    const n=v as Statement|Expression;
    if(n.kind==='function-decl'||n.kind==='function-expr')functions.set(n,(functions.get(n)??0)+1);
    if(n.kind==='call'&&n.preserveBoundary&&!n.inlineForIdentity){
      let callee=n.callee;
      while(callee.kind==='paren')callee=callee.expression;
      if(callee.kind==='identifier'){
        if(byRead.has(callee))ambiguous.add(callee);
        byRead.set(callee,n);
      }
    }
    work.push(...Object.values(v));
  }
  if(byRead.size<3)return ast;

  const {bindings,globals}=analyzeBindings(ast.body);
  const presentation=analyzeCallBoundaries(ast.body), selected=new Set<Statement>();
  for(const b of bindings){
    const s=b.declaration;
    if(s.kind!=='function-decl'||!s.local||b.scope===s.body||s.name!==b.name||globals.has(b.name)||
       b.captured||b.writes.length||b.reads.length<3||functions.get(s)!==1)continue;
    if(!b.reads.every(({node})=>{
      const c=byRead.get(node);
      return c&&!ambiguous.has(node)&&!presentation.grouped.has(c)&&!presentation.direct.has(c);
    }))continue;
    selected.add(s);
  }
  if(!selected.size)return ast;
  const body=rewriteBlocks(ast.body,block=>{
    const out:Statement[]=[];
    for(const s of block.statements){
      out.push(s);
      if(s.kind==='function-decl'&&selected.has(s))
        out.push({kind:'assign',targets:[ident(s.name)],values:[ident(s.name)]});
    }
    return out.length===block.statements.length?block:{...block,statements:out};
  });
  return {...ast,body};
}
