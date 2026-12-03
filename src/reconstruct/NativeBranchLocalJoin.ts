import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {block,ident,type Chunk,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

function usesName(value:unknown,name:string):boolean {
  const todo=[value];let fuel=1000;
  while(todo.length&&fuel-->0){
    const next=todo.pop();
    if(!next||typeof next!=="object")continue;
    const node=next as {kind?:string;name?:string};
    if(node.kind==="identifier"&&node.name===name)return true;
    todo.push(...Object.values(next));
  }
  return todo.length!==0;
}

/** Optimized branches can spell one native lexical result as two AST locals
 * and two returns. Restore the shared declaration only with the exact native
 * nil opening, both writes/returns and one lifetime covering the fork. */
export function recoverNativeBranchLocalJoin(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const declarations=new Map(bindings.filter(b=>b.declaration.kind==="local"&&b.declaration.names.length===1)
    .map(b=>[b.declaration,b]));
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes]){
    const old=owners.get(node);
    owners.set(node,old===undefined||old===b?b:null);
  }
  const body=rewriteBlocks(ast.body,scope=>{
    if(scope.statements.length<3||scope.statements.length>12)return scope;
    const [fork,no]=scope.statements, done=scope.statements.at(-1);
    if(fork?.kind!=="if"||fork.test.kind!=="identifier"||fork.alternate||fork.branches.length)return scope;
    const yes=fork.consequent.statements[0],early=fork.consequent.statements.at(-1);
    if(early?.kind!=="return"||early.values.length!==1||early.values[0]?.kind!=="identifier"||
      done?.kind!=="return"||done.values.length!==1||done.values[0]?.kind!=="identifier"||
      yes?.kind!=="local"||yes.names.length!==1||yes.values.length!==1||
      no?.kind!=="local"||no.names.length!==1||no.values.length!==1||
      fork.consequent.statements.slice(1,-1).some(s=>s.kind!=="assign"&&s.kind!=="expression-stmt")||
      scope.statements.slice(2,-1).some(s=>s.kind!=="assign"&&s.kind!=="expression-stmt"))return scope;
    const name=yes.names[0]!,a=declarations.get(yes),b=declarations.get(no);
    const ad=yes.definition,bd=no.definition;
    if(name!==no.names[0]||!a||!b||a===b||a.captured||b.captured||a.writes.length||b.writes.length||
      owners.get(early.values[0])!==a||owners.get(done.values[0])!==b||
      a.reads.some(r=>owners.get(r.node)!==a||r.declarationRoot)||b.reads.some(r=>owners.get(r.node)!==b||r.declarationRoot)||
      ad?.debugName!==name||bd?.debugName!==name||ad.prototypeId!==bd.prototypeId||ad.register!==bd.register||
      usesName(fork.test,name)||usesName(yes.values[0],name)||usesName(no.values[0],name))return scope;
    const p=raw.prototypes[ad.prototypeId],np=module.prototypes[ad.prototypeId];
    const x=early.nativeReturn,y=done.nativeReturn;
    if(!p?.lineInfo||!np||x?.prototypeId!==p.id||y?.prototypeId!==p.id)return scope;
    const rawReturn=(pc:number)=>{
      const at=np.instructions.find(s=>s.pc===pc);
      return at?.originalPc??at?.pc;
    };
    const first=p.instructions[0]?.opcode===Opcode.PREPVARARGS?1:0;
    const init=p.instructions[first];
    const yi=p.instructions.findIndex(s=>s.pc===rawReturn(x.pc)), ni=p.instructions.findIndex(s=>s.pc===rawReturn(y.pc));
    const yr=p.instructions[yi],nr=p.instructions[ni],lastYes=p.instructions[yi-1],other=p.instructions[yi+1];
    const reg=ad.register;
    if(init?.opcode!==Opcode.LOADNIL||init.a!==reg||reg<p.numParams||yi<first+2||ni<=yi+1||
      yr?.opcode!==Opcode.RETURN||nr?.opcode!==Opcode.RETURN||yr.b!==2||nr.b!==2||yr.a!==reg||nr.a!==reg||
      !lastYes||lastYes.opcode!==Opcode.SETTABLEKS||lastYes.b!==reg||!other||ad.pc>=yr.pc||
      bd.pc<=yr.pc||bd.pc>=nr.pc)return scope;
    const rl=lineAt(p,yr.pc),fl=lineAt(p,nr.pc);
    if(rl===undefined||fl===undefined||rl>=fl||lineAt(p,lastYes.pc)!==rl)return scope;
    const range=p.locals.filter(s=>s.name===name&&s.register===reg&&s.startPc===init.pc+init.width&&
      s.endPc===nr.pc+nr.width);
    if(range.length!==1||p.locals.some(s=>s!==range[0]&&s.register===reg&&
      s.startPc<range[0]!.endPc&&s.endPc>range[0]!.startPc))return scope;
    const guard=p.instructions.slice(first+1,yi).filter(s=>s.pc<ad.pc&&s.opcode===Opcode.JUMPIFNOT&&s.jumpTarget===other.pc);
    const defines=p.instructions.slice(first+1,ni).filter(s=>s.defs.includes(reg));
    if(guard.length!==1||defines.length!==2||defines[0]!.pc!==ad.pc||defines[1]!.pc!==bd.pc)return scope;
    const store=(d:typeof yes):Statement=>({kind:"assign",targets:[ident(name)],values:d.values});
    return {...scope,statements:[
      {kind:"local",names:[name],values:[]},
      {...fork,consequent:block([store(yes),...fork.consequent.statements.slice(1,-1)]),
        alternate:block([store(no),...scope.statements.slice(2,-1)])},
      done,
    ]};
  });
  return body===ast.body?ast:{...ast,body};
}
