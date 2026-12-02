import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

/** Remove scalar boolean reboxing from an actual control test. Outside this
 * context double negation may promise a boolean, not the original value.
 * Each operand still executes once and in the same order. */
export function simplifyTruthContextPresentation(ast:Chunk):Chunk{
  function truth(e:Expression,depth=0):Expression{
    if(depth>24)return e;
    if(e.kind==="paren"){
      const inside=truth(e.expression,depth+1);
      return inside===e.expression?e:{...e,expression:inside};
    }
    if(e.kind==="unary"&&e.op==="not"){
      let inner=e.argument,n=0;
      while(inner.kind==="paren"&&n++<24)inner=inner.expression;
      if(inner.kind==="unary"&&inner.op==="not")return truth(inner.argument,depth+1);
      const next=truth(e.argument,depth+1);
      return next===e.argument?e:{...e,argument:next};
    }
    if(e.kind==="binary"&&(e.op==="and"||e.op==="or")){
      const left=truth(e.left,depth+1),right=truth(e.right,depth+1);
      return left===e.left&&right===e.right?e:{...e,left,right};
    }
    return e;
  }
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const rows=b.statements.map((s):Statement=>{
      if(s.kind==="while"||s.kind==="repeat"){
        const test=truth(s.test);
        if(test!==s.test){changed=true;return {...s,test};}
      }else if(s.kind==="if"){
        const test=truth(s.test),branches=s.branches.map(a=>{
          const t=truth(a.test);
          return t===a.test?a:{...a,test:t};
        });
        if(test!==s.test||branches.some((a,i)=>a!==s.branches[i])){changed=true;return {...s,test,branches};}
      }
      return s;
    });
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
