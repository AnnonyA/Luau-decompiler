import type {Block,Chunk,Expression,FunctionDeclaration,FunctionExpression} from "../ast/Ast.js";

/** Rejoin branch-local empty returns immediately before one common final
 * diagnostic into a short-circuit ladder. Both layouts evaluate the outer
 * condition once, skip the inner condition on a false outer test, and
 * either invoke that single diagnostic or fall off the function. */
export function recoverTerminalFallbackLadders(ast:Chunk):Chunk {
  const pending:unknown[]=[ast.body], visited=new Set<object>(), bodies=new Set<Block>();
  let budget=100000;
  while(pending.length&&budget-->0){
    const current=pending.pop();
    if(!current||typeof current!=="object"||visited.has(current))continue;
    visited.add(current);
    const fn=current as FunctionDeclaration|FunctionExpression;
    if(fn.kind==="function-decl"||fn.kind==="function-expr")bodies.add(fn.body);
    pending.push(...Object.values(current));
  }
  if(pending.length)return ast;
  const peelReturn=(b:Block):Block|undefined=>{
    const tail=b.statements.at(-1);
    if(b.statements.length<2||tail?.kind!=="return"||tail.values.length!==0)return;
    return {...b,statements:b.statements.slice(0,-1)};
  };
  for(const b of bodies){
    const outer=b.statements.at(-2), tail=b.statements.at(-1);
    if(outer?.kind!=="if"||outer.branches.length||outer.alternate||outer.consequent.statements.length!==1||
      tail?.kind!=="expression-stmt"||(tail.expression.kind!=="call"&&tail.expression.kind!=="method-call"))continue;
    const inner=outer.consequent.statements[0];
    if(inner?.kind!=="if"||inner.consequent.statements.length!==0||
      !inner.branches.length||inner.branches.length>4||!inner.alternate)continue;
    const alternative=peelReturn(inner.alternate);
    const branches=inner.branches.map(({test,body})=>({test,body:peelReturn(body)}));
    if(!alternative||branches.some(x=>!x.body))continue;
    const not:Expression=outer.test.kind==="unary"&&outer.test.op==="not"?outer.test.argument:
      {kind:"unary",op:"not",argument:outer.test};
    b.statements.splice(b.statements.length-2,2,{...outer,
      test:{kind:"binary",op:"or",left:not,right:inner.test},
      consequent:{kind:"block",statements:[tail]},
      branches:branches.map(x=>({test:x.test,body:x.body!})),
      alternate:alternative,
    });
  }
  return ast;
}
