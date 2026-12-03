import type { Chunk } from "../ast/Ast.js";
import {foldTemporaries} from "../ast/TempFolding.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

const relations=new Set(["==","~=","<",">","<=",">="]);

/** A reused debug spelling can protect an unrelated register scratch. Verify
 * two ordered, fixed-one producers in the native comparison and a different
 * debug slot for the adopted name. Retain all declared and ambiguous locals. */
export function recoverComparisonScratch(ast:Chunk, module:BytecodeModule):Chunk {
  if (!module.prototypes.some(p=>p.locals.length>0)) return ast;
  const instructionIndex=new Map<number,Map<number,number>>();
  return foldTemporaries(ast,{onlyProvenScratch(local, consumer, read) {
    const def=local.definition;
    if (!def || def.debugName || local.values[0]?.kind!=="call" ||
        consumer.kind!=="if" || consumer.test.kind!=="binary" ||
        !relations.has(consumer.test.op) || consumer.test.left!==read) return false;
    const right=consumer.test.right;
    if (right.kind!=="call" || right.evaluation?.ownerProtoId!==def.prototypeId || right.evaluation.pc<=def.pc) return false;
    const p=module.prototypes[def.prototypeId];
    if (!p || !p.locals.some(d=>d.name===local.names[0] && d.register!==def.register) ||
        p.locals.some(d=>d.name===local.names[0] && d.register===def.register)) return false;
    let index=instructionIndex.get(p.id);
    if (!index) { index=new Map(p.instructions.map((insn,index)=>[insn.pc,index])); instructionIndex.set(p.id,index); }
    const a=index.get(def.pc), b=index.get(right.evaluation.pc);
    if (a===undefined || b===undefined || b<=a || b-a>10) return false;
    const first=p.instructions[a]!, second=p.instructions[b]!, jump=p.instructions[b+1];
    if (first.opcode!==Opcode.CALL || first.c!==2 || first.a!==def.register ||
        second.opcode!==Opcode.CALL || second.c!==2 || second.a===first.a || !jump ||
        jump.opcode<Opcode.JUMPIFEQ || jump.opcode>Opcode.JUMPIFNOTLT ||
        jump.a!==first.a || jump.aux!==second.a) return false;
    return !p.locals.some(d=>d.register===def.register && d.startPc<=jump.pc && d.endPc>def.pc);
  }});
}
