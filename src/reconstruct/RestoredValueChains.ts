import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";

type BlockIf=Extract<Statement,{kind:"if"}>;
type Local=Extract<Statement,{kind:"local"}>;
type Assignment=Extract<Statement,{kind:"assign"}>;
const unwrap=(e:Expression):Expression=>e.kind==="paren"?unwrap(e.expression):e;
const join=(op:"and"|"or",left:Expression,right:Expression):Expression=>({kind:"binary",op,left,right});
const record=(e:Expression)=>e.kind==="call"?e.nativeRestoredAppend:undefined;

/** Recover value (not truthiness) chains once the exact native effectful
 * helper was reconstructed. Only a private result cell and a shared actual
 * fallback PC are allowed. False and nil remain distinct returned values. */
export function recoverRestoredValueChains(ast:Chunk):Chunk{
  const {bindings}=analyzeBindings(ast.body),decls=new Map<Local,LexicalBinding>();
  const refs=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)decls.set(b.declaration,b);
    for(const r of [...b.reads,...b.writes])refs.set(r.node,refs.has(r.node)&&refs.get(r.node)!==b?null:b);
  }
  const assigned=(s:Statement|undefined,b:LexicalBinding):{row:Assignment;value:Expression}|undefined=>
    s?.kind==="assign"&&s.targets.length===1&&refs.get(s.targets[0]!)===b&&s.values.length===1?
      {row:s,value:s.values[0]!}:undefined;
  function guardCell(guard:BlockIf,b:LexicalBinding):boolean|undefined{
    const t=unwrap(guard.test),invert=t.kind==="unary"&&t.op==="not";
    const value=invert?unwrap(t.argument):t;
    return value.kind==="identifier"&&refs.get(value)===b?invert:undefined;
  }
  function occurrences(e:Expression):Set<Expression>{
    const out=new Set<Expression>(),pending:unknown[]=[e];
    while(pending.length&&out.size<600){
      const node=pending.pop();
      if(!node||typeof node!=="object"||out.has(node as Expression))continue;
      out.add(node as Expression);
      for(const child of Object.values(node))pending.push(child);
    }
    return out;
  }
  function hasWitness(e:Expression):boolean{
    return [...occurrences(e)].some(x=>!!record(x));
  }
  function identifierOrLiteral(first:Expression,second:Expression):boolean{
    const a=unwrap(first),b=unwrap(second);
    return a.kind==="literal"&&b.kind==="literal"&&Object.is(a.value,b.value)||
      a.kind==="identifier"&&b.kind==="identifier"&&!!refs.get(a)&&refs.get(a)===refs.get(b);
  }
  function sameFallback(first:Expression,second:Expression):boolean{
    const a=unwrap(first),b=unwrap(second),x=record(a),y=record(b);
    return !!x&&!!y&&x.prototypeId===y.prototypeId&&x.writePc===y.writePc&&x.copyPc===y.copyPc&&
      a.kind==="call"&&b.kind==="call"&&a.callee.kind==="identifier"&&b.callee.kind==="identifier"&&
      a.callee.name===b.callee.name&&a.args.length===b.args.length&&
      a.args.every((arg,index)=>identifierOrLiteral(arg,b.args[index]!));
  }
  const rebuilt=new WeakSet<Local>();
  const body=rewriteBlocks(ast.body,block=>{
    const result:Statement[]=[];
    let changed=false;
    for(let i=0;i<block.statements.length;i++){
      const s=block.statements[i]!,first=block.statements[i+1];
      if(s.kind!=="local"||s.values.length>1||first?.kind!=="if"||first.branches.length){
        result.push(s);continue;
      }
      const b=decls.get(s);
      if(!b||b.captured||!b.reads.length){result.push(s);continue;}
      const rows=first.consequent.statements,initial=assigned(rows[0],b);
      if(!initial){result.push(s);continue;}
      const nested=rows[1];
      const subsequent=nested?.kind==="if"&&nested.branches.length===0&&!nested.alternate&&
        nested.consequent.statements.length===1?assigned(nested.consequent.statements[0],b):undefined;
      const sense=nested?.kind==="if"&&subsequent?guardCell(nested,b):undefined;
      const expects=new Set<Statement>([initial.row]);
      if(subsequent)expects.add(subsequent.row);
      const inputs:Expression[]=[initial.value];
      if(subsequent)inputs.push(subsequent.value);
      let merged:Expression|undefined;
      if(s.values.length===1&&!first.alternate&&(rows.length===1||rows.length===2&&sense!==undefined)){
        const invert=guardCell(first,b);
        if(invert!==undefined){
          const rhs=subsequent?join(sense?"or":"and",initial.value,subsequent.value):initial.value;
          inputs.push(s.values[0]!);
          merged=join(invert?"or":"and",s.values[0]!,rhs);
        }
      }else if(!s.values.length&&rows.length===2&&subsequent&&sense!==undefined&&first.alternate?.statements.length===1){
        const other=assigned(first.alternate.statements[0],b),test=unwrap(first.test);
        const invert=test.kind==="unary"&&test.op==="not";
        const a=invert?unwrap(test.argument):test;
        if(other&&sameFallback(other.value,subsequent.value)&&sense!==invert){
          expects.add(other.row);inputs.push(a,other.value);
          merged=join(invert?"and":"or",join(invert?"or":"and",a,initial.value),subsequent.value);
        }
      }
      if(!merged||!inputs.some(hasWitness)||
         b.writes.some(w=>!expects.has(w.statement))||
         inputs.some(e=>{
           const t=occurrences(e);
           return t.size>=600||b.reads.some(r=>t.has(r.node));
         })){result.push(s);continue;}
      const local:Local={...s,values:[merged]};rebuilt.add(local);result.push(local);i++;changed=true;
    }
    return changed?{...block,statements:result}:block;
  });
  if(body===ast.body)return ast;
  const secondBindings=new Map<Local,LexicalBinding>();
  for(const b of analyzeBindings(body).bindings)
    if(b.declaration.kind==="local"&&rebuilt.has(b.declaration))secondBindings.set(b.declaration,b);
  // Dropping a local can stop rooting a collectable object before the
  // right-hand arm executes. A syntactic boolean/absence value is safe;
  // dynamic call results and arithmetic metamethod results are not.
  function noRoot(e:Expression,depth=0):boolean{
    if(depth>14)return false;
    e=unwrap(e);
    if(e.kind==="literal")return e.value===null||typeof e.value==="boolean"||typeof e.value==="number";
    if(e.kind==="unary")return e.op==="not";
    if(e.kind!=="binary")return false;
    if(["==","~=","<","<=",">",">="].includes(e.op))return true;
    return e.op==="and"?noRoot(e.right,depth+1):
      e.op==="or"&&noRoot(e.left,depth+1)&&noRoot(e.right,depth+1);
  }
  const compact=rewriteBlocks(body,b=>{
    const rows:Statement[]=[];let edited=false;
    for(let i=0;i<b.statements.length;i++){
      const prior=b.statements[i]!,next=b.statements[i+1];
      const live=prior.kind==="local"?secondBindings.get(prior):undefined;
      const expr=next?.kind==="local"&&next.values.length===1?unwrap(next.values[0]!):undefined;
      const head=expr?.kind==="binary"&&(expr.op==="and"||expr.op==="or")?unwrap(expr.left):undefined;
      if(prior.kind!=="local"||prior.types?.some(Boolean)||!live||live.captured||live.writes.length||
         live.reads.length!==1||!noRoot(prior.values[0]!)||next?.kind!=="local"||
         expr?.kind!=="binary"||head?.kind!=="unary"||head.op!=="not"||
         unwrap(head.argument)!==live.reads[0]!.node){rows.push(prior);continue;}
      rows.push({...next,values:[{...expr,left:{...head,argument:prior.values[0]!}}]});
      i++;edited=true;
    }
    return edited?{...b,statements:rows}:b;
  });
  return {...ast,body:compact};
}
