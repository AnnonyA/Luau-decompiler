import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type SIf=Extract<Statement,{kind:"if"}>;
type Ret=Extract<Statement,{kind:"return"}>;
type Assign=Extract<Statement,{kind:"assign"}>;
type IfExpr=Extract<Expression,{kind:"if-expr"}>;
const identical=(a:Expression|undefined,b:Expression|undefined):boolean=>
  a?.kind==="literal"&&b?.kind==="literal"&&Object.is(a.value,b.value);
const query=(e:Expression):boolean=>e.kind==="call"?!!e.nativeInlineIteratorQuery:
  e.kind==="unary"&&e.op==="not"&&e.argument.kind==="call"&&!!e.argument.nativeInlineIteratorQuery;
const inverse=(test:Expression):Expression=>test.kind==="binary"&&(test.op==="=="||test.op==="~=")?
  {...test,op:test.op==="=="?"~=":"=="}:{kind:"unary",op:"not",argument:test};
const glue=(first:Expression,condition:Expression,last:Expression):Expression=>({
  kind:"binary",op:"or",left:first,right:{kind:"binary",op:"and",left:condition,right:last},
});
const leaf=(s:Statement|undefined):s is SIf=>s?.kind==="if"&&!s.branches.length&&!s.alternate&&s.consequent.statements.length===1;
const statement=(s:Statement|undefined):s is SIf=>s?.kind==="if"&&!s.branches.length&&!!s.alternate&&
  s.consequent.statements.length===1&&s.alternate.statements.length===1;
const ret=(s:Statement|undefined):s is Ret=>s?.kind==="return"&&s.values.length===1;
const assign=(s:Statement|undefined):s is Assign=>s?.kind==="assign"&&s.targets.length===1&&
  s.targets[0]?.kind==="identifier"&&s.values.length===1;
const result=(e:Expression|undefined):e is IfExpr=>e?.kind==="if-expr"&&!e.branches.length&&query(e.test)&&
  e.consequent.kind==="literal"&&e.alternate.kind==="literal"&&!identical(e.consequent,e.alternate);

function scalarProducer(raw:Prototype,pc:number,register:number){
  const i=raw.instructions.findIndex(op=>op.pc===pc),before=raw.instructions[i-1];
  if(!before||before.a!==register)return;
  if(before.opcode===Opcode.LOADN)return {value:before.d};
  if(before.opcode===Opcode.LOADNIL)return {value:null};
  if(before.opcode===Opcode.LOADB&&before.c===0)return {value:before.b!==0};
  if(before.opcode!==Opcode.LOADK&&before.opcode!==Opcode.LOADKX)return;
  const k=raw.constants[before.constantIndex??-1];
  return k?.kind==="nil"?{value:null}:k&&"value" in k?{value:k.value}:undefined;
}

/** Restore the two shared leaves around an already certified iterator
 * query. The logical expression preserves exactly which observations occur
 * on each path; no lookup, type inspection or iterator is duplicated. */
export function recoverNativeIteratorDecisions(ast:Chunk,module:BytecodeModule):Chunk{
  const bindings=analyzeBindings(ast.body).bindings,writes=new Map<Expression,LexicalBinding|null>();
  for(const binding of bindings)for(const w of binding.writes)
    writes.set(w.node,writes.has(w.node)&&writes.get(w.node)!==binding?null:binding);
  function escapes(a:Ret,b:Ret):boolean{
    const x=a.nativeExit,y=b.nativeExit;
    if(!x||!y||x.prototypeId!==y.prototypeId||x.pc===y.pc||x.register!==y.register)return false;
    const p=module.prototypes[x.prototypeId],raw=p&&normalizationSource(p);
    if(!raw||raw.instructions.length>150)return false;
    const returns=raw.instructions.filter(op=>op.opcode===Opcode.RETURN);
    if(returns.length!==2||!returns.every(op=>op.b===2&&op.a===x.register))return false;
    const sa=scalarProducer(raw,x.pc,x.register),sb=scalarProducer(raw,y.pc,y.register);
    const va=a.values[0]!,vb=b.values[0]!;
    return !!sa&&!!sb&&va.kind==="literal"&&vb.kind==="literal"&&
      Object.is(sa.value,va.value)&&Object.is(sb.value,vb.value)&&!identical(va,vb);
  }
  const body=rewriteBlocks(ast.body,b=>{
    const out:Statement[]=[];
    let change=false;
    for(let i=0;i<b.statements.length;i++){
      const s=b.statements[i]!,t=b.statements[i+1],u=b.statements[i+2];
      if(leaf(s)&&leaf(t)&&ret(u)){
        const a=s.consequent.statements[0],c=t.consequent.statements[0],v=u.values[0];
        if(ret(a)&&ret(c)&&result(v)&&identical(a.values[0],v.consequent)&&
           identical(c.values[0],v.alternate)&&escapes(a,c)){
          out.push({...s,test:glue(s.test,inverse(t.test),v.test),consequent:block([a])},c);
          i+=2;change=true;continue;
        }
      }
      if(statement(s)){
        const inner=s.consequent.statements[0],first=s.alternate!.statements[0];
        if(statement(inner)&&assign(first)){
          const one=inner.consequent.statements[0],two=inner.alternate!.statements[0],own=writes.get(first.targets[0]!);
          if(own&&!own.captured&&assign(one)&&assign(two)&&writes.get(one.targets[0]!)===own&&
             writes.get(two.targets[0]!)===own){
            const v=one.values[0];
            if(result(v)&&identical(first.values[0],v.consequent)&&identical(two.values[0],v.alternate)){
              out.push({...one,values:[{...v,test:glue(inverse(s.test),inner.test,v.test)}]});
              change=true;continue;
            }
          }
        }
      }
      out.push(s);
    }
    return change?{...b,statements:out}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
