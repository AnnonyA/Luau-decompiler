import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

const restored=(e:Expression|undefined):e is Extract<Expression,{kind:"call"}>=>e?.kind==="call"&&!!e.nativeRestoredDecision;
type Loc=Extract<Statement,{kind:"local"}>;

/** A reconstructed decision packet can leave reused blank slots. Give an
 * unobserved blank cell the lifetime of its first mandatory assignment.
 * A run of single-use decisions then returns to the original ordered argument
 * slots, without moving ahead of a callee lookup or an earlier argument. */
export function recoverNativeDecisionOperands(ast:Chunk):Chunk{
  function bindingIndex(chunk:Chunk){
    const bindings=analyzeBindings(chunk.body).bindings,refs=new Map<Expression,LexicalBinding|null>();
    for(const b of bindings)for(const r of [...b.reads,...b.writes])
      refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
    return {bindings,refs};
  }
  const original=bindingIndex(ast);
  const first=rewriteBlocks(ast.body,b=>{
    const rows=b.statements;
    if(!rows.some(s=>s.kind==="assign"&&s.values.length===1&&restored(s.values[0])))return b;
    const order=new Map(rows.map((r,i)=>[r,i])),remove=new Set<Statement>(),replace=new Map<Statement,Statement>();
    for(const s of rows){
      if(s.kind!=="assign"||s.targets.length!==1||s.targets[0]?.kind!=="identifier"||
         s.values.length!==1||!restored(s.values[0]))continue;
      const cell=original.refs.get(s.targets[0]),decl=cell?.declaration as Loc|undefined;
      if(!cell||cell.captured||cell.writes.length!==1||decl?.kind!=="local"||decl.names.length!==1||
         decl.values.length||decl.types?.some(Boolean)||!order.has(decl))continue;
      const start=order.get(decl)!,finish=order.get(s)!;
      if(start>=finish||finish-start>16||cell.reads.some(r=>(order.get(r.statement)??-1)<=finish))continue;
      remove.add(decl);replace.set(s,{...decl,values:s.values});
    }
    return replace.size?{...b,statements:rows.filter(s=>!remove.has(s)).map(s=>replace.get(s)??s)}:b;
  });
  const intermediate=first===ast.body?ast:{...ast,body:first};
  const {bindings,refs}=first===ast.body?original:bindingIndex(intermediate);
  const declared=new Map<Statement,LexicalBinding>();
  for(const cell of bindings){
    if(cell.declaration.kind==="local"&&cell.declaration.names.length===1)declared.set(cell.declaration,cell);
  }
  const calculated=rewriteBlocks(first,b=>{
    const out:Statement[]=[];
    for(const row of b.statements){
      const sink=row.kind==="expression-stmt"?row.expression:
        (row.kind==="return"||row.kind==="local")&&row.values.length===1?row.values[0]:undefined;
      if(sink?.kind!=="call"||!sink.evaluation||sink.callee.kind!=="identifier"){
        out.push(row);continue;
      }
      const target=refs.get(sink.callee);
      if(!target||target.writes.length||target.captured){out.push(row);continue;}
      const pick=new Map<number,Expression>();
      let k=sink.args.length;
      for(let i=out.length-1;i>=0&&out.length-i<=8;i--){
        const previous=out[i]!,cell=declared.get(previous);
        if(previous.kind!=="local"||previous.values.length!==1||!restored(previous.values[0])||
           !cell||cell.captured||cell.writes.length||cell.reads.length!==1||cell.reads[0]!.statement!==row)break;
        const found=sink.args.indexOf(cell.reads[0]!.node);
        if(found<0||found>=k||sink.open&&found===sink.args.length-1)break;
        const value=previous.values[0];
        pick.set(found,found===sink.args.length-1?{kind:"paren",expression:value}:value);k=found;
      }
      if(!pick.size){out.push(row);continue;}
      // Every unstaged argument before the last restored one must be an
      // inert read of a private cell; writes by these calls cannot change it.
      const final=Math.max(...pick.keys());
      if(sink.args.slice(0,final).some((arg,i)=>{
        if(pick.has(i)||arg.kind==="literal")return false;
        const slot=arg.kind==="identifier"?refs.get(arg):undefined;
        return !slot||slot.captured;
      })){out.push(row);continue;}
      const v={...sink,args:sink.args.map((arg,i)=>pick.get(i)??arg)};
      out.length-=pick.size;
      if(row.kind==="expression-stmt")out.push({...row,expression:v});
      else if(row.kind==="local"||row.kind==="return")out.push({...row,values:[v]});
      else out.push(row);
    }
    return out.length===b.statements.length?b:{...b,statements:out};
  });
  return calculated===first?intermediate:{...intermediate,body:calculated};
}
