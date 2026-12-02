import {block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

const returned=(expr:Expression):Statement=>({
  kind:"return",
  values:[expr.kind==="call"||expr.kind==="method-call"||expr.kind==="vararg"?{kind:"paren",expression:expr}:expr],
});

/** Restore the original separate scalar exits only after helper matching
 * and closure presentation. The compact form remains their canonical input. */
export function restorePhysicalReturnBranches(ast:Chunk):Chunk{
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const statements:Statement[]=[];
    for(const s of b.statements){
      const value=s.kind==="return"&&s.values.length===1?s.values[0]:undefined;
      if(value?.kind!=="if-expr"||!value.nativeBranchReturn){
        statements.push(s);continue;
      }
      changed=true;
      statements.push({
        kind:"if",test:value.test,consequent:block([returned(value.consequent)]),
        branches:value.branches.map(arm=>({test:arm.test,body:block([returned(arm.value)])})),
        ...(value.branches.length?{alternate:block([returned(value.alternate)])}:{}),
      });
      if(!value.branches.length)statements.push(returned(value.alternate));
    }
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
