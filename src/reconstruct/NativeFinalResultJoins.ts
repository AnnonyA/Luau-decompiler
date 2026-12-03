import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Block,Chunk,ReturnStatement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

const indexedStore=new Set([Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN]);

/** On a conditional-store path Luau can emit a duplicate fixed return
 * immediately after that store. Join only arms whose fallthrough reaches
 * the very same outer local, without an intervening statement or loop. */
export function recoverNativeFinalResultJoins(ast:Chunk, module:BytecodeModule):Chunk {
  const candidates:Array<{body:Block;inner:ReturnStatement;outer:ReturnStatement}>=[];
  const todo:unknown[]=[ast.body];
  let fuel=75_000;
  while(todo.length&&--fuel>0){
    const node=todo.pop();
    if(!node||typeof node!=="object")continue;
    todo.push(...Object.values(node));
    if((node as Block).kind!=="block")continue;
    const {statements}=node as Block, outer=statements.at(-1), last=statements.at(-2);
    if(outer?.kind!=="return"||!outer.nativeReturn||outer.values[0]?.kind!=="identifier"||
      last?.kind!=="if"||(!last.branches.length&&!last.alternate))continue;
    const arms:Array<{body:Block;depth:number}>=[last.consequent,...last.branches.map(b=>b.body),
      ...(last.alternate?[last.alternate]:[])].map(body=>({body,depth:0}));
    while(arms.length&&--fuel>0){
      const {body,depth}=arms.pop()!, inner=body.statements.at(-1), store=body.statements.at(-2);
      if(body.statements.some(s=>s.kind==="local"||s.kind==="function-decl"))continue;
      if(inner?.kind==="if"&&depth<12)
        arms.push(...[inner.consequent,...inner.branches.map(b=>b.body),...(inner.alternate?[inner.alternate]:[])]
          .map(body=>({body,depth:depth+1})));
      if(depth===0||inner?.kind!=="return"||!inner.nativeReturn||inner.values[0]?.kind!=="identifier"||
         store?.kind!=="assign"||store.targets.length!==1||
         (store.targets[0]?.kind!=="index"&&store.targets[0]?.kind!=="property"))continue;
      candidates.push({body,inner,outer});
    }
  }
  if(!candidates.length)return ast;
  const {bindings}=analyzeBindings(ast.body), owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of b.reads)
    owners.set(node,owners.has(node)&&owners.get(node)!==b?null:b);
  for(const {body,inner,outer} of candidates){
    const name=owners.get(inner.values[0]!);
    if(!name||name!==owners.get(outer.values[0]!)||body.statements.at(-1)!==inner)continue;
    const a=inner.nativeReturn!, b=outer.nativeReturn!, p=module.prototypes[a.prototypeId];
    if(!p||a.prototypeId!==b.prototypeId||a.pc>b.pc)continue;
    const i=p.instructions.findIndex(insn=>insn.pc===a.pc);
    const x=p.instructions[i],y=p.instructions.find(insn=>insn.pc===b.pc),prev=p.instructions[i-1];
    if(x?.opcode!==Opcode.RETURN||y?.opcode!==Opcode.RETURN||x.b!==2||y.b!==2||x.a!==y.a)continue;
    if(a.pc!==b.pc){
      const line=lineAt(p,a.pc),outLine=lineAt(p,b.pc);
      if(!prev||prev.pc+prev.width!==a.pc||!indexedStore.has(prev.opcode)||
        line===undefined||outLine===undefined||line>=outLine||lineAt(p,prev.pc)!==line)continue;
    }
    body.statements.pop();
  }
  return ast;
}
