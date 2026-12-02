import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

type Call=Extract<Expression,{kind:"call"|"method-call"}>;
const call=(e:Expression|undefined):Call|undefined=>e?.kind==="call"||e?.kind==="method-call"?e:undefined;
const scalar=(e:Expression):Expression=>e.kind==="call"||e.kind==="method-call"||e.kind==="vararg"?{kind:"paren",expression:e}:e;
const branch=(e:Expression)=>e.kind==="if-expr"&&!e.branches.length?e:undefined;
const one=(s:Statement|undefined)=>s?.kind==="return"&&s.values.length===1?s.values[0]:undefined;
const assign=(s:Statement|undefined)=>s?.kind==="assign"&&s.targets.length===1&&s.targets[0]?.kind==="identifier"&&s.values.length===1?s:undefined;

/** A lifted scalar call can leave the same fallback emitted on both sides
 * of an outer guard. Both the observation and the fallback are still
 * short-circuit regions. Check lexical identity and count reads before
 * pulling the call's result into the condition. */
export function recoverGuardedScalarFallbacks(ast:Chunk):Chunk{
  const refs=new Map<object,LexicalBinding|null>(),decl=new Map<Statement,LexicalBinding>();
  for(const b of analyzeBindings(ast.body).bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)decl.set(b.declaration,b);
    for(const r of [...b.reads,...b.writes])
      refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  function comparable(a:Expression,b:Expression,depth=0):boolean{
    if(depth>12||a.kind!==b.kind)return false;
    const next=(p:Expression,q:Expression)=>comparable(p,q,depth+1);
    if(a.kind==="literal"&&b.kind==="literal")return Object.is(a.value,b.value);
    if(a.kind==="identifier"&&b.kind==="identifier"){
      const x=refs.get(a);return !!x&&x===refs.get(b);
    }
    if(a.kind==="paren"&&b.kind==="paren")return next(a.expression,b.expression);
    if(a.kind==="property"&&b.kind==="property")return a.name===b.name&&next(a.object,b.object);
    if(a.kind==="index"&&b.kind==="index")return next(a.table,b.table)&&next(a.key,b.key);
    if(a.kind==="unary"&&b.kind==="unary")return a.op===b.op&&next(a.argument,b.argument);
    if(a.kind==="binary"&&b.kind==="binary")return a.op===b.op&&next(a.left,b.left)&&next(a.right,b.right);
    return false;
  }
  function inner(s:Statement,value:Expression){
    const b=branch(value),owned=decl.get(s);
    if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||s.types?.some(Boolean)||
       !owned||owned.captured||owned.writes.length||owned.reads.length!==1||
       !b||owned.reads[0]!.node!==b.test)return;
    const op=call(s.values[0]);
    return op?{b,op}:undefined;
  }
  const condition=(outer:Expression,inner:Expression):Expression=>({kind:"binary",op:"and",left:outer,right:scalar(inner)});
  const body=rewriteBlocks(ast.body,b=>{
    const rows:Statement[]=[];
    let changed=false;
    for(let i=0;i<b.statements.length;i++){
      const a=b.statements[i]!;
      if(a.kind!=="if"||a.branches.length||a.consequent.statements.length!==2){rows.push(a);continue;}
      const [local,s]=a.consequent.statements;
      if(!local||!s){rows.push(a);continue;}
      if(!a.alternate){
        const y=one(s),z=one(b.statements[i+1]),part=y&&inner(local,y);
        if(part&&z&&comparable(part.b.alternate,z)){
          rows.push({...a,test:condition(a.test,part.op),consequent:block([{kind:"return",values:[scalar(part.b.consequent)]}])});
          changed=true;continue;
        }
      }else if(a.alternate.statements.length===1){
        const yes=assign(s),no=assign(a.alternate.statements[0]),part=yes&&inner(local,yes.values[0]!);
        const owner=yes&&refs.get(yes.targets[0]!);
        if(part&&no&&owner&&!owner.captured&&owner===refs.get(no.targets[0]!)&&comparable(part.b.alternate,no.values[0]!)){
          rows.push({...yes,nativeWrite:undefined,values:[{...part.b,test:condition(a.test,part.op)}]});
          changed=true;continue;
        }
      }
      rows.push(a);
    }
    return changed?{...b,statements:rows}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
