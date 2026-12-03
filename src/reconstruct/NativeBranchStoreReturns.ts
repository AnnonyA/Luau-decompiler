import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import { block, type Chunk, type Expression, type ReturnStatement, type Statement } from "../ast/Ast.js";
import { rewriteBlocks } from "../ast/AstWalk.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";

type Store=Extract<Statement,{kind:"assign"}>;

/** The optimized compiler can duplicate a following scalar return at the
 * end of each store arm. When the early epilogue inherits the store line
 * and both arms keep the same receiver and key, emit a single continuation
 * without moving any store, callable expression, or lookup. */
export function recoverNativeBranchStoreReturns(ast:Chunk, normalized:BytecodeModule, raw:BytecodeModule):Chunk {
  const proven=new Map<number,Set<number>>();
  const isStore=(op:Opcode)=>op===Opcode.SETTABLE||op===Opcode.SETTABLEKS||op===Opcode.SETTABLEN;
  for(const p of raw.prototypes){
    if(!p.lineInfo)continue;
    const early=new Set<number>();
    for(let i=1;i<p.instructions.length;i++){
      const a=p.instructions[i-1]!,b=p.instructions[i]!;
      if(b.opcode===Opcode.RETURN&&b.b===2&&isStore(a.opcode)&&a.b===b.a&&
        lineAt(p,a.pc)===lineAt(p,b.pc))early.add(b.pc);
    }
    if(early.size)proven.set(p.id,early);
  }
  if(!proven.size)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const references=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const prior=references.get(r.node);
    references.set(r.node,prior===undefined||prior===b?b:null);
  }
  const stable=(v:Expression)=>{
    const b=references.get(v);
    return b&&!b.writes.length&&!b.captured?b:undefined;
  };
  const sameTarget=(a:Expression,b:Expression,ret:LexicalBinding):boolean=>{
    if(a.kind==="property"&&b.kind==="property")
      return a.name===b.name&&stable(a.object)===ret&&stable(b.object)===ret;
    if(a.kind==="index"&&b.kind==="index"){
      if(stable(a.table)!==ret||stable(b.table)!==ret)return false;
      return a.key.kind==="literal"&&b.key.kind==="literal"&&Object.is(a.key.value,b.key.value)||
        !!references.get(a.key)&&references.get(a.key)===references.get(b.key);
    }
    return false;
  };
  const readArm=(s:Statement[]):[Store,ReturnStatement]|undefined=>{
    const [write,fixed]=s;
    if(s.length===2&&write?.kind==="assign"&&write.targets.length===1&&write.values.length===1&&
      fixed?.kind==="return"&&fixed.values.length===1&&fixed.values[0]?.kind==="identifier"&&fixed.nativeReturn)
      return [write,fixed];
  };
  const origin=(site:NonNullable<ReturnStatement["nativeReturn"]>)=>{
    const n=normalized.prototypes[site.prototypeId]?.instructions.find(i=>i.pc===site.pc);
    return n?.originalPc??n?.pc;
  };
  const body=rewriteBlocks(ast.body,b=>{
    const guard=b.statements.at(-3), first=guard?.kind==="if"?readArm(guard.consequent.statements):undefined;
    const second=readArm(b.statements.slice(-2));
    if(guard?.kind!=="if"||guard.alternate||guard.branches.length||!first||!second)return b;
    const [x,r]=first,[y,s]=second;
    const receiver=stable(r.values[0]!);
    if(!receiver||stable(s.values[0]!)!==receiver||!sameTarget(x.targets[0]!,y.targets[0]!,receiver)||
      r.nativeReturn!.prototypeId!==s.nativeReturn!.prototypeId)return b;
    const id=r.nativeReturn!.prototypeId, p=raw.prototypes[id];
    const left=origin(r.nativeReturn!),right=origin(s.nativeReturn!);
    if(!p||left===undefined||right===undefined||left>=right||!proven.get(id)?.has(left))return b;
    const l=p.instructions.findIndex(i=>i.pc===left), t=p.instructions.findIndex(i=>i.pc===right);
    const a=p.instructions[l-1],c=p.instructions[t-1],end=p.instructions[t];
    if(!a||!c||!end||end.opcode!==Opcode.RETURN||end.b!==2||a.opcode!==c.opcode||
      a.b!==c.b||end.a!==c.b||a.c!==c.c||a.aux!==c.aux||
      (lineAt(p,end.pc)??0)<=(lineAt(p,c.pc)??0))return b;
    return {...b,statements:[...b.statements.slice(0,-3),
      {...guard,consequent:block([x]),alternate:block([y])},s]};
  });
  return body===ast.body?ast:{...ast,body};
}
