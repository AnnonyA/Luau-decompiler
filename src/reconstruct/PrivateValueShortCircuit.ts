import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

const scalar=(e:Expression):Expression=>e.kind==="call"||e.kind==="method-call"||e.kind==="vararg"?
  {kind:"paren",expression:e}:e;

/** A private return cell can represent a chain of value-preserving logical
 * fallbacks, not a boolean reduction. Every source effect remains one
 * observation, and a false/nil call result is returned as-is. */
export function recoverPrivateValueShortCircuit(ast:Chunk):Chunk{
  const declared=new Map<Statement,LexicalBinding>(),byUse=new Map<Expression,LexicalBinding|null>();
  for(const b of analyzeBindings(ast.body).bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)declared.set(b.declaration,b);
    for(const r of [...b.reads,...b.writes])
      byUse.set(r.node,byUse.has(r.node)&&byUse.get(r.node)!==b?null:b);
  }
  const body=rewriteBlocks(ast.body,b=>{
    const rows=b.statements;
    for(let i=Math.max(0,rows.length-18);i+3<rows.length;i++){
      const seed=rows[i]!;
      if(seed.kind!=="local"||seed.names.length!==1||seed.values.length>1||seed.types?.some(Boolean))continue;
      const offset=seed.values.length?0:1,stop=rows[i+1+offset];
      if(
         stop?.kind!=="if"||stop.branches.length||stop.alternate||stop.consequent.statements.length!==1)continue;
      const binding=declared.get(seed),returnValue=stop.consequent.statements[0];
      if(!binding||binding.captured||binding.scope!==b||!binding.writes.length||
         stop.test.kind!=="identifier"||byUse.get(stop.test)!==binding||
         returnValue?.kind!=="return"||returnValue.values.length!==1||
         byUse.get(returnValue.values[0]!)!==binding)continue;
      let fuel=180;
      const own=(e:Expression|undefined)=>!!e&&byUse.get(e)===binding;
      const assigned=(s:Statement|undefined)=>s?.kind==="assign"&&s.targets.length===1&&s.values.length===1&&
         own(s.targets[0])?s.values[0]:undefined;
      const returns=(s:Statement|undefined)=>s?.kind==="return"&&s.values.length===1?s.values[0]:undefined;
      function independent(e:Expression){
        const todo:unknown[]=[e];
        while(todo.length){
          const node=todo.pop();
          if(!node||typeof node!=="object")continue;
          if(--fuel<0||own(node as Expression))return false;
          todo.push(...Object.values(node));
        }
        return true;
      }
      function end(path:Statement[],depth:number):Expression|undefined{
        if(--fuel<0||depth>6||!path.length||path.length>7)return;
        const [a,c,d]=path,first=returns(a);
        if(path.length===1&&first&&independent(first))return scalar(first);
        const value=assigned(a);
        if(value&&independent(value)){
          const last=returns(c);
          if(path.length===2&&own(last))return scalar(value);
          if(path.length===3&&c?.kind==="if"&&!c.branches.length&&!c.alternate&&
             own(c.test)&&own(returns(d))){
            const truthy=end(c.consequent.statements,depth+1);
            if(truthy)return {kind:"binary",op:"and",left:scalar(value),right:truthy};
          }
          return;
        }
        if(a?.kind!=="if"||a.branches.length||!independent(a.test))return;
        const yes=end(a.consequent.statements,depth+1);
        const no=a.alternate?(path.length===1?end(a.alternate.statements,depth+1):undefined):
          end(path.slice(1),depth+1);
        if(yes&&no)return {kind:"if-expr",test:a.test,consequent:yes,branches:[],alternate:no};
      }
      const initial=seed.values[0]??assigned(rows[i+1]);
      const fallback=end(rows.slice(i+2+offset),0);
      if(!initial||!independent(initial)||!fallback)continue;
      const expression:Expression={kind:"binary",op:"or",left:scalar(initial),right:fallback};
      return {...b,statements:[...rows.slice(0,i),{kind:"return",values:[expression]}]};
    }
    return b;
  });
  return body===ast.body?ast:{...ast,body};
}
