import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {forEachChildExpression,rewriteBlocks} from "../ast/AstWalk.js";

/** A value default can omit its true move in native code. With a private
 * local target, reusing the old value on that path is effect-free. Preserve
 * test order and the scalar adjustment of the conditional fallback. */
export function recoverScalarDefaultValues(ast:Chunk):Chunk {
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  const writes=new Map<Expression,LexicalBinding|null>(),readOwners=new Map<Expression,LexicalBinding|null>();
  for(const binding of bindings) {
    for(const {node} of binding.writes){
      if(!writes.has(node))writes.set(node,binding);
      else if(writes.get(node)!==binding)writes.set(node,null);
    }
    for(const {node} of binding.reads){
      if(!readOwners.has(node))readOwners.set(node,binding);
      else if(readOwners.get(node)!==binding)readOwners.set(node,null);
    }
  }
  if(!writes.size)return ast;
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
      if(statement.kind!=="if"||statement.branches.length||statement.consequent.statements.length>1||
        statement.alternate?.statements.length!==1) continue;
      const store=statement.alternate.statements[0]!;
      if(store.kind!=="assign"||store.targets.length!==1||store.values.length!==1)continue;
      const target=store.targets[0]!,fallback=store.values[0]!;
      const binding=writes.get(target);
      if(target.kind!=="identifier"||!binding||binding.captured||globals.has(target.name)||
         hasFunction(fallback)||fallback.kind==="vararg") continue;
      let selected:Expression=ident(target.name);
      const inner=statement.consequent.statements[0];
      if(inner){
        // A nested type default adjusts a formal in two stages. Do not
        // disguise general local flag/state updates as a default expression.
        const owner=binding.declaration,test=statement.test;
        if((owner.kind!=="function-decl"&&owner.kind!=="function-expr")||binding.scope!==owner.body||
           test.kind!=="binary"||test.op!=="=="||test.right.kind!=="literal"||test.right.value!=="number"||
           test.left.kind!=="call"||test.left.open||test.left.args.length!==1||
           readOwners.get(test.left.args[0]!)!==binding||test.left.callee.kind!=="identifier"||
           !["type","typeof"].includes(test.left.callee.name)||readOwners.has(test.left.callee)||
           globalWrites.has(test.left.callee.name))continue;
        if(inner.kind!=="if"||inner.branches.length||inner.alternate||inner.consequent.statements.length!==1)continue;
        const change=inner.consequent.statements[0]!;
        if(change.kind!=="assign"||change.targets.length!==1||change.values.length!==1||
          writes.get(change.targets[0]!)!==binding||hasFunction(change.values[0]!)||change.values[0]!.kind==="vararg")continue;
        selected={kind:"if-expr",test:inner.test,branches:[],consequent:change.values[0]!,alternate:selected};
      }
      const value:Expression={kind:"if-expr",test:statement.test,consequent:selected,branches:[],alternate:fallback};
      if(statements===b.statements)statements=statements.slice();
      const replacement:Statement={...store,values:[value]};
      statements[index]=replacement;
    }
    return statements===b.statements?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
