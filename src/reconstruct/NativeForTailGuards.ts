import {block,type Chunk,type Statement,type GenericForStatement,type IfStatement,type Assignment} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {isFastCall,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

/** Keep a direct native for-loop latch as an ordinary conditional body rather
 * than a synthesized continue. This selects a compact presentation when both
 * spellings are equivalent, and does not claim to recover source formatting. */
export function recoverNativeForTailGuards(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  function indexedTransfer(loop:GenericForStatement,guard:IfStatement,tail:Assignment):boolean {
    if(loop.names.length!==2||loop.iterators.length!==1||loop.body.statements.length!==2||
      tail.targets.length!==1||tail.values.length!==1)return false;
    const iter=loop.iterators[0],target=tail.targets[0],value=tail.values[0],test=guard.test;
    if(iter?.kind!=="call"||iter.open||iter.callee.kind!=="identifier"||
      !(iter.callee.name==="pairs"||iter.callee.name==="ipairs")||
      target?.kind!=="index"||target.table.kind!=="identifier"||
      target.key.kind!=="identifier"||target.key.name!==loop.names[0]||
      value?.kind!=="identifier"||value.name!==loop.names[1]||test.kind!=="index"||
      test.table.kind!=="identifier"||test.key.kind!=="identifier"||test.key.name!==value.name)return false;
    const site=iter.evaluation;
    if(!site)return false;
    const n=normal.prototypes[site.ownerProtoId],p=raw.prototypes[site.ownerProtoId];
    const mapped=n?.instructions.find(i=>i.pc===site.pc),code=p?.instructions;
    if(!mapped||!p?.lineInfo||!code)return false;
    const at=code.findIndex(i=>i.pc===(mapped.originalPc??mapped.pc));
    const [call,prep,member,branch,store,latch]=at<0?[]:code.slice(at,at+6);
    if(!call||!prep||!member||!branch||!store||!latch||
      (call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.b!==2||call.c!==4||
      ![Opcode.FORGPREP,Opcode.FORGPREP_NEXT,Opcode.FORGPREP_INEXT].includes(prep.opcode)||
      prep.a!==call.a||prep.jumpTarget!==latch.pc||latch.opcode!==Opcode.FORGLOOP||
      latch.a!==prep.a||latch.jumpTarget!==member.pc||(latch.aux??0)%256!==2)return false;
    const keyReg=prep.a+3,valueReg=prep.a+4;
    if(member.opcode!==Opcode.GETTABLE||member.c!==valueReg||member.b>=prep.a||
      branch.opcode!==Opcode.JUMPIF||branch.a!==member.a||branch.jumpTarget!==latch.pc||
      store.opcode!==Opcode.SETTABLE||store.a!==valueReg||store.b>=prep.a||store.c!==keyReg||
      code.some(i=>i.jumpTarget!==undefined&&i!==latch&&i.jumpTarget>=member.pc&&i.jumpTarget<latch.pc))return false;
    const line=lineAt(p,member.pc);
    return line!==undefined&&line===lineAt(p,branch.pc)&&lineAt(p,store.pc)===line+1;
  }
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const statements=b.statements.map((s):Statement=>{
      if(s.kind!=="generic-for"&&s.kind!=="numeric-for")return s;
      const items=s.body.statements,guard=items.at(-2),tail=items.at(-1);
      if(guard?.kind!=="if"||guard.branches.length||guard.alternate||
        guard.consequent.statements.length!==1||guard.consequent.statements[0]?.kind!=="continue"||!tail)return s;
      const joined=():Statement=>{
        changed=true;
        const test=guard.test.kind==="unary"&&guard.test.op==="not"?guard.test.argument:
          {kind:"unary" as const,op:"not" as const,argument:guard.test};
        return {...s,body:block([...items.slice(0,-2),{...guard,test,consequent:block([tail])}])};
      };
      if(s.kind==="generic-for"&&tail.kind==="assign"&&indexedTransfer(s,guard,tail))return joined();
      if(tail.kind!=="expression-stmt"||tail.expression.kind!=="call")return s;
      const site=tail.expression.evaluation;
      if(!site)return s;
      const n=normal.prototypes[site.ownerProtoId],p=raw.prototypes[site.ownerProtoId];
      if(!p?.lineInfo||!n)return s;
      const invoke=n.instructions.find(i=>i.pc===site.pc);
      const code=p.instructions,at=code.findIndex(i=>i.pc===(invoke?.originalPc??invoke?.pc));
      const call=code[at],latch=code[at+1];
      if(!call||!latch||(call.opcode!==Opcode.CALL&&call.opcode!==Opcode.CALLFB)||call.c!==1||
        latch.opcode!==(s.kind==="numeric-for"?Opcode.FORNLOOP:Opcode.FORGLOOP))return s;
      const line=lineAt(p,call.pc);
      if(line===undefined)return s;
      let i=at-1;
      while(i>=0&&at-i<=14&&lineAt(p,code[i]!.pc)===line)i--;
      const branch=code[i];
      if(!branch||at-i>14||branch.jumpTarget!==latch.pc||(lineAt(p,branch.pc)??-1)+1!==line||
        (branch.opcode!==Opcode.JUMPIF&&branch.opcode!==Opcode.JUMPIFNOT)||
        code.slice(i+1,at).some(x=>x.jumpTarget!==undefined&&(!isFastCall(x.opcode)||x.jumpTarget!==latch.pc)||
          x.opcode===Opcode.CALL||x.opcode===Opcode.CALLFB||x.opcode===Opcode.RETURN)||
        code.some(x=>x.jumpTarget!==undefined&&x.pc<branch.pc&&x.jumpTarget>branch.pc&&x.jumpTarget<latch.pc))return s;
      return joined();
    });
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
