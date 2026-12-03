import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Statement} from "../ast/Ast.js";
import {forEachIdentifier,rewriteBlocks} from "../ast/AstWalk.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

/** A constructor built in a scratch slot then moved into an already
 * declared local belongs to that assignment, not to a generated alias.
 * Keep the native blank declaration (and its capture cell), and refuse an
 * initializer that would capture its spelling with its scope extended. */
export function recoverForwardConstructors(ast:Chunk,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding>();
  for(const b of bindings)if(b.declaration.kind==="local"&&b.declaration.names.length===1)owners.set(b.declaration,b);
  if(!owners.size)return ast;
  const body=rewriteBlocks(ast.body,b=>{
    const statements:Statement[]=[];
    for(let n=0;n<b.statements.length;n++){
      const scratch=b.statements[n]!,target=b.statements[n+1],assign=b.statements[n+2];
      if(scratch.kind==="local"&&scratch.names.length===1&&scratch.values.length===1&&
        scratch.values[0]?.kind==="table"&&!scratch.debugDeclaration&&!scratch.definition?.debugName&&
        target?.kind==="local"&&target.names.length===1&&target.values.length===0&&target.definition&&
        assign?.kind==="assign"&&assign.targets.length===1&&assign.values.length===1&&
        assign.targets[0]?.kind==="identifier"&&assign.values[0]?.kind==="identifier"){
        const tmp=owners.get(scratch),dst=owners.get(target),def=target.definition;
        const p=raw.prototypes[def.prototypeId],moveAt=p?.instructions.findIndex(i=>i.pc===def.pc)??-1;
        const move=moveAt>=0?p?.instructions[moveAt]:undefined;
        const stripped=p?.locals.length===0&&!def.debugName;
        if(tmp&&!tmp.captured&&!tmp.writes.length&&tmp.reads.length===1&&tmp.reads[0]!.node===assign.values[0]&&
          dst?.writes.some(w=>w.node===assign.targets[0])&&(stripped||target.names[0]===def.debugName)&&
          p?.lineInfo&&move?.opcode===Opcode.MOVE&&move.a===def.register&&move.a!==move.b){
          let capture=false;
          forEachIdentifier(scratch, name=>{if(name===target.names[0])capture=true;});
          const live=p.locals.filter(l=>l.register===def.register&&l.name===def.debugName&&l.startPc<move.pc&&l.endPc>move.pc);
          const allocationIndex=Math.max(0,moveAt-180);
          let alloc=moveAt-1;
          while(alloc>=allocationIndex&&!p.instructions[alloc]!.defs.includes(move.b))alloc--;
          const table=p.instructions[alloc],nil=p.instructions[alloc-1];
          const safe=alloc>=allocationIndex&&nil?.opcode===Opcode.LOADNIL&&nil.a===move.a&&
            table?.a===move.b&&(table.opcode===Opcode.DUPTABLE||table.opcode===Opcode.NEWTABLE)&&
            (stripped
              ? (lineAt(p,nil.pc)??0)>0&&(lineAt(p,nil.pc)??0)<(lineAt(p,table.pc)??0)&&
                (lineAt(p,table.pc)??0)<=(lineAt(p,move.pc)??0)
              : live.length===1&&live[0]!.startPc===table.pc)&&
            p.instructions.slice(alloc,moveAt).every(i=>i.jumpTarget===undefined&&i.opcode!==Opcode.RETURN&&
              !i.defs.includes(move.a)&&!i.uses.includes(move.a)&&
              !(i.capture&&i.capture.type!==CaptureType.UPVAL&&i.capture.source===move.a));
          if(!capture&&safe){
            statements.push(target,{...assign,values:scratch.values});n+=2;continue;
          }
        }
      }
      statements.push(scratch);
    }
    return statements.length===b.statements.length?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
