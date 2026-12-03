import type {Block,Chunk,Expression,Statement} from '../ast/Ast.js';
import {mapChildExpressions,mapStatementBlocks,mapStatementExpressions} from '../ast/AstWalk.js';
import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';

type Facts=ReadonlyMap<LexicalBinding,boolean>;

/** A redundant loop transfer can survive lowering below the opposite guard.
 * Remove only the unreachable transfer and its pure local test. Never drop
 * a short-circuit operand, traverse a mutable cell, or rename a binding. */
export function removeImpossibleLoopGuards(ast:Chunk):Chunk {
  const root=replaceReferences(ast,new Map());
  const {bindings}=analyzeBindings(root.body);
  const stable=new Map<object,LexicalBinding>();
  for(const b of bindings) {
    if(b.captured||b.writes.length||b.declaration.kind==='numeric-for'||b.declaration.kind==='generic-for')continue;
    for(const r of b.reads)if(!r.declarationRoot)stable.set(r.node,b);
  }
  let changed=false;
  const noFacts=new Map<LexicalBinding,boolean>();
  function leaf(expression:Expression):[LexicalBinding,boolean]|undefined {
    let e=expression,positive=true;
    for(let fuel=24;fuel>0;fuel--){
      if(e.kind==='paren'){e=e.expression;continue;}
      if(e.kind==='unary'&&e.op==='not'){positive=!positive;e=e.argument;continue;}
      const b=e.kind==='identifier'?stable.get(e):undefined;
      return b?[b,positive]:undefined;
    }
  }
  function withFact(facts:Facts,expr:Expression,wanted:boolean):Facts {
    const next=new Map(facts);
    const work=[{expr,wanted}];
    for(let fuel=48;work.length&&fuel>0;--fuel){
      const item=work.pop()!;
      const e=item.expr, truth=item.wanted;
      if(e.kind==='paren'){work.push({expr:e.expression,wanted:truth});continue;}
      if(e.kind==='unary'&&e.op==='not'){work.push({expr:e.argument,wanted:!truth});continue;}
      if(e.kind==='binary'&&(e.op==='and'&&truth||e.op==='or'&&!truth)){
        work.push({expr:e.left,wanted:truth},{expr:e.right,wanted:truth});
        continue;
      }
      const b=e.kind==='identifier'?stable.get(e):undefined;
      if(b){
        const previous=next.get(b);
        if(previous!==undefined&&previous!==truth)return facts;
        next.set(b,truth);
      }
    }
    return next;
  }
  function negate(e:Expression):Expression {
    // De Morgan's laws preserve both order and short-circuiting. Equality
    // and inequality have the same __eq observation; ordering does not.
    if(e.kind==='unary'&&e.op==='not')return e.argument;
    if(e.kind==='binary'&&(e.op==='and'||e.op==='or'))
      return {...e,op:e.op==='and'?'or':'and',left:negate(e.left),right:negate(e.right)};
    if(e.kind==='binary'&&(e.op==='=='||e.op==='~='))
      return {...e,op:e.op==='=='?'~=':'=='};
    return {kind:'unary',op:'not',argument:e};
  }
  function isImpossibleTransfer(s:Extract<Statement,{kind:'if'}>|undefined,facts:Facts):boolean {
    if(s?.kind!=='if'||s.branches.length||s.alternate||s.consequent.statements.length!==1)return false;
    const only=s.consequent.statements[0];
    const test=leaf(s.test);
    return !!test&&facts.get(test[0])===!test[1]&&(only?.kind==='continue'||only?.kind==='break');
  }
  function visitExpression(e:Expression):Expression {
    const mapped=mapChildExpressions(e,visitExpression);
    if(mapped.kind!=='function-expr')return mapped;
    return {...mapped,body:visitBlock(mapped.body,noFacts)};
  }
  function visitBlock(body:Block,facts:Facts):Block {
    const statements:Statement[]=[];
    for(const s of body.statements){
      if(s.kind==='if'){
        if(isImpossibleTransfer(s,facts)){
          changed=true;
          continue;
        }
        let remaining=withFact(facts,s.test,false);
        const taking=withFact(facts,s.test,true);
        const [first,...tail]=s.consequent.statements;
        if(s.alternate&&!s.branches.length&&tail.length&&first?.kind==='if'&&isImpossibleTransfer(first,taking)){
          // This shape is the two-path guard plus a tail that did not take
          // the loop transfer. Preserve its explicit, pure second test as
          // an elseif; the implicit final path cannot follow the first.
          const consequent=visitBlock(s.alternate,remaining);
          const body=visitBlock({...s.consequent,statements:tail},taking);
          const guarded={...s,test:negate(s.test),consequent,
            branches:[{test:negate(first.test),body}],alternate:undefined};
          statements.push(mapStatementExpressions(guarded,visitExpression));
          changed=true;
          continue;
        }
        const consequent=visitBlock(s.consequent,taking);
        const branches=s.branches.map(branch=>{
          const body=visitBlock(branch.body,withFact(remaining,branch.test,true));
          remaining=withFact(remaining,branch.test,false);
          return {...branch,body};
        });
        const mapped={...s,consequent,branches,alternate:s.alternate?visitBlock(s.alternate,remaining):undefined};
        statements.push(mapStatementExpressions(mapped,visitExpression));
      }else{
        const next=mapStatementExpressions(s,visitExpression);
        statements.push(mapStatementBlocks(next,b=>visitBlock(b,s.kind==='function-decl'?noFacts:facts)));
      }
    }
    return {...body,statements};
  }
  const body=visitBlock(root.body,noFacts);
  return changed?{...root,body}:ast;
}
