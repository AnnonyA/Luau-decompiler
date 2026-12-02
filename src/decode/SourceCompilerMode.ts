import {Opcode} from "./Opcode.js";
import type {BytecodeModule} from "./Prototype.js";

/** The stock compiler emits ordinary short-integer AST constants as
 * LOADK only when constant folding is disabled. Optimized FASTCALL2K
 * fallback setups also load constants via LOADK; decline any module that
 * uses this protocol or shows an optimized import/closure. In this
 * conservative layout, BytecodeBuilder has not copied jumps into RETURNs. */
export function hasUnoptimizedLayout(module:BytecodeModule):boolean {
  if(module.version<9||module.version>14)return false;
  let witness=false, walked=0;
  for(const p of module.prototypes){
    for(const op of p.instructions){
      if(++walked>100_000||op.opcode===Opcode.FASTCALL2K||op.opcode===Opcode.DUPCLOSURE||
         op.opcode===Opcode.GETIMPORT)return false;
      if(op.opcode!==Opcode.LOADK&&op.opcode!==Opcode.LOADKX)continue;
      const k=p.constants[op.constantIndex??-1];
      if(k?.kind==="number"&&Number.isInteger(k.value)&&k.value>=-32768&&k.value<=32767&&
         !Object.is(k.value,-0))witness=true;
    }
  }
  return witness;
}

