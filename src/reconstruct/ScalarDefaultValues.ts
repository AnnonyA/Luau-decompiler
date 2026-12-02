import {analyzeBindings} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {forEachChildExpression,rewriteBlocks} from "../ast/AstWalk.js";

/** A value default can omit its true move in native code. With a private
 * local target, reusing the old value on that path is effect-free. Preserve
 * test order and the scalar adjustment of the conditional fallback. */
export function recoverScalarDefaultValues(ast:Chunk):Chunk {
  const {bindings,globals}=analyzeBindings(ast.body);
  const privateWrites=new Set<Expression>();
  const ambiguousWrites=new Set<Expression>();
  for(const binding of bindings) for(const {node} of binding.writes)
    (binding.captured?ambiguousWrites:privateWrites).add(node);
  if(!privateWrites.size)return ast;
  for(const node of ambiguousWrites)privateWrites.delete(node);
  const hasFunction=(e:Expression, depth=0):boolean=>{
    if(depth>24||e.kind==="function-expr")return true;
    let found=false;
    forEachChildExpression(e, child=>{if(!found)found=hasFunction(child,depth+1);});
    return found;
  };
  const body=rewriteBlocks(ast.body,b=>{
    let statements=b.statements;
    for(let index=0;index<statements.length;index++){
      const statement=statements[index]!;
      if(statement.kind!=="if"||statement.branches.length||statement.consequent.statements.length||
        statement.alternate?.statements.length!==1) continue;
      const store=statement.alternate.statements[0]!;
      if(store.kind!=="assign"||store.targets.length!==1||store.values.length!==1)continue;
      const target=store.targets[0]!,fallback=store.values[0]!;
      if(target.kind!=="identifier"||!privateWrites.has(target)||globals.has(target.name)||
         hasFunction(fallback)||fallback.kind==="vararg") continue;
      const value:Expression={kind:"if-expr",test:statement.test,consequent:ident(target.name),branches:[],alternate:fallback};
      if(statements===b.statements)statements=statements.slice();
      const replacement:Statement={...store,values:[value]};
      statements[index]=replacement;
    }
    return statements===b.statements?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
