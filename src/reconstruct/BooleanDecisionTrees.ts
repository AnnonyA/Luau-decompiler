import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

const comparisons = new Set(["==","~=","<","<=",">",">="]);
type Local = Extract<Statement,{kind:"local"}>;
const bool = (value:boolean):Expression => ({kind:"literal",value});
function literalBoolean(e:Expression):boolean|undefined {
  while(e.kind==="paren")e=e.expression;
  return e.kind==="literal"&&typeof e.value==="boolean"?e.value:undefined;
}
function isBoolean(e:Expression,depth=0):boolean {
  if(depth>24)return false;
  switch(e.kind){
    case "literal": return typeof e.value==="boolean";
    case "paren":return isBoolean(e.expression,depth+1);
    case "unary":return e.op==="not";
    case "binary":return comparisons.has(e.op)||
      (e.op==="and"||e.op==="or")&&isBoolean(e.left,depth+1)&&isBoolean(e.right,depth+1);
    case "if-expr":return isBoolean(e.consequent,depth+1)&&isBoolean(e.alternate,depth+1)&&
      e.branches.every(arm=>isBoolean(arm.value,depth+1));
    default:return false;
  }
}
function truth(e:Expression):Expression {
  return isBoolean(e)?e:{kind:"unary",op:"not",argument:{kind:"unary",op:"not",argument:e}};
}
function falsity(e:Expression):Expression {
  // Negating a relational operator by changing it is not valid for NaN
  // or custom metamethods. Preserve exactly the original comparison.
  return e.kind==="unary"&&e.op==="not"?truth(e.argument):{kind:"unary",op:"not",argument:e};
}
function combine(test:Expression,yes:Expression,no:Expression):Expression {
  const y=literalBoolean(yes),n=literalBoolean(no);
  // Never discard the test when the two leaves happen to agree: its
  // evaluation may invoke a metamethod, throw, or have other side effects.
  if(y===true&&n===false)return truth(test);
  if(y===false&&n===true)return falsity(test);
  if(n===false)return {kind:"binary",op:"and",left:truth(test),right:yes};
  if(y===true)return {kind:"binary",op:"or",left:truth(test),right:no};
  if(y===false)return {kind:"binary",op:"and",left:falsity(test),right:no};
  if(n===true)return {kind:"binary",op:"or",left:falsity(test),right:yes};
  return {kind:"if-expr",test,consequent:yes,branches:[],alternate:no};
}

/** Fold a private boolean result cell into its returned value. Only writes
 * to that exact lexical cell and complete if/else subtrees are admissible.
 * Every test executes once at the original decision point; all leaves
 * remain boolean, even when a guard can return a non-boolean or nil. */
export function recoverBooleanDecisionTrees(ast:Chunk):Chunk {
  const byDecl=new Map<Local,LexicalBinding>();
  for(const b of analyzeBindings(ast.body).bindings) {
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)byDecl.set(b.declaration,b);
  }
  const body=rewriteBlocks(ast.body,block=>{
    const statements:Statement[]=[];
    let changed=false;
    for(let i=0;i<block.statements.length;i++){
      const s=block.statements[i]!,root=block.statements[i+1],ret=block.statements[i+2];
      if(s.kind!=="local"||s.values.length!==1||root?.kind!=="if"||
         ret?.kind!=="return"||ret.values.length!==1){statements.push(s);continue;}
      const b=byDecl.get(s),initial=literalBoolean(s.values[0]!);
      if(initial===undefined||!b||b.captured||!b.writes.length||
         b.reads.length!==1||b.reads[0]!.node!==ret.values[0]){
        statements.push(s);continue;
      }
      const targets=new Set<Expression>(b.writes.map(w=>w.node));
      const seen=new Set<Expression>();
      let budget=64;
      function sequence(rows:readonly Statement[],fallback:Expression,depth:number):Expression|undefined{
        if(depth>20)return;
        if(!rows.length)return fallback;
        // A literal reset may stand before the next test. Do not move
        // or substitute an effectful expression across that test.
        if(rows.length>2)return;
        let value=fallback;
        for(let i=0;i<rows.length;i++){
          if(--budget<0)return;
          const row=rows[i]!;
          if(row.kind==="assign"&&row.targets.length===1&&targets.has(row.targets[0]!)&&
             row.values.length===1&&isBoolean(row.values[0]!)&&
             (i===rows.length-1||literalBoolean(row.values[0]!)!==undefined)){
            seen.add(row.targets[0]!);
            value=row.values[0]!;
          }else if(row.kind==="if"&&i===rows.length-1){
            const yes=sequence(row.consequent.statements,value,depth+1);
            let no=row.alternate?sequence(row.alternate.statements,value,depth+1):value;
            if(!yes||!no||row.branches.length>12)return;
            for(let a=row.branches.length-1;a>=0;a--){
              const arm=row.branches[a]!,result=sequence(arm.body.statements,value,depth+1);
              if(!result)return;
              no=combine(arm.test,result,no);
            }
            value=combine(row.test,yes,no);
          }else return;
        }
        return value;
      }
      const result=sequence([root],bool(initial),0);
      if(!result||seen.size!==targets.size){statements.push(s);continue;}
      statements.push({...ret,values:[result]});i+=2;changed=true;
    }
    return changed?{...block,statements}:block;
  });
  return body===ast.body?ast:{...ast,body};
}
