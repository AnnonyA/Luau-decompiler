import {block, type Chunk} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt, type BytecodeModule} from "../decode/Prototype.js";

/** Recover an authored bare nil guard that the CFG printer rendered as a
 * terminal non-nil effect block. A shared implicit return is not evidence
 * for a guard: the native early return must have its own source line. */
export function recoverNativeTerminalGuards(ast:Chunk, normal:BytecodeModule, raw:BytecodeModule):Chunk {
  const guards = new Map<number,{guard:number; call:number}>();
  for (const proto of raw.prototypes) {
    const ins=proto.instructions;
    if (!proto.lineInfo || ins.length < 5 || ins.length > 35) continue;
    const returns=ins.filter(i=>i.opcode===Opcode.RETURN);
    const [early,tail]=returns;
    if (returns.length!==2 || !early || !tail || early.b!==1 || tail.b!==1 || tail!==ins.at(-1)) continue;
    const split=ins.indexOf(early), branch=ins[split-1], first=ins[split+1], effect=ins.at(-2);
    if (!branch || !first || !effect?.call || effect.call.resultCount!==0 || branch.jumpTarget!==first.pc ||
        ins.some(i=>i!==branch && i.jumpTarget!==undefined) ||
        ins.filter(i=>i.call?.resultCount===0).length!==1) continue;
    const compare=ins[split-2];
    const comparesNil = branch.opcode===Opcode.JUMPXEQKNIL && branch.aux===0x80000000 ||
      branch.opcode===Opcode.JUMPIFNOTEQ && compare?.opcode===Opcode.LOADNIL &&
      compare.a!==branch.a && compare.a===branch.aux;
    if (!comparesNil) continue;
    const guardLine=lineAt(proto,branch.pc), returnLine=lineAt(proto,early.pc),
      bodyLine=lineAt(proto,first.pc), tailLine=lineAt(proto,tail.pc);
    if (guardLine===undefined || returnLine===undefined || bodyLine===undefined || tailLine===undefined ||
        !(guardLine>0 && guardLine<returnLine && returnLine<bodyLine && bodyLine<tailLine)) continue;
    guards.set(proto.id,{guard:early.pc,call:effect.pc});
  }
  if(!guards.size)return ast;
  const body=rewriteBlocks(ast.body,(current,isFunctionBody)=>{
    if(!isFunctionBody || current===ast.body || current.statements.length!==1)return current;
    const [statement]=current.statements;
    if(statement?.kind!=="if" || statement.branches.length || statement.alternate || statement.consequent.statements.length!==1)return current;
    const test=statement.test, [work]=statement.consequent.statements;
    if(test.kind!=="binary" || test.op!=="~=" ||
      !((test.left.kind==="identifier"&&test.right.kind==="literal"&&test.right.value===null) ||
        (test.right.kind==="identifier"&&test.left.kind==="literal"&&test.left.value===null)) ||
      work?.kind!=="expression-stmt" || (work.expression.kind!=="call" && work.expression.kind!=="method-call"))return current;
    const e=work.expression.evaluation;
    if(!e)return current;
    const guard=guards.get(e.ownerProtoId);
    const native=normal.prototypes[e.ownerProtoId]?.instructions.find(i=>i.pc===e.pc);
    if(!guard || (native?.originalPc??native?.pc)!==guard.call)return current;
    return {...current,statements:[{...statement,test:{...test,op:"=="},consequent:block([
      {kind:"return",values:[],nativeReturn:{prototypeId:e.ownerProtoId,pc:guard.guard}},
    ])},work]};
  });
  return body===ast.body?ast:{...ast,body};
}
