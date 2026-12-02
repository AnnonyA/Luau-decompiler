import {analyzeBindings} from "../analysis/Bindings.js";
import type {CallExpression,Chunk,Expression} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {BuiltinFunction as B,isFastCall,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";

// Luau 0.747 Builtins.cpp::getBuiltinInfo results == 1, and the same IDs
// in the v9–v14 bytecode model. Do not infer this from the library name.
const single = new Map<number,string>([
  [B.RAWGET,"rawget"],[B.RAWSET,"rawset"],[B.RAWEQUAL,"rawequal"],[B.RAWLEN,"rawlen"],
  [B.TYPE,"type"],[B.TYPEOF,"typeof"],[B.TONUMBER,"tonumber"],[B.TOSTRING,"tostring"],
  [B.GETMETATABLE,"getmetatable"],[B.SETMETATABLE,"setmetatable"],
  [B.STRING_LEN,"string.len"],[B.STRING_SUB,"string.sub"],[B.STRING_CHAR,"string.char"],
  [B.MATH_ABS,"math.abs"],[B.MATH_CEIL,"math.ceil"],[B.MATH_FLOOR,"math.floor"],
  [B.MATH_SQRT,"math.sqrt"],[B.MATH_MAX,"math.max"],[B.MATH_MIN,"math.min"],
  [B.MATH_CLAMP,"math.clamp"],[B.MATH_SIGN,"math.sign"],[B.MATH_ROUND,"math.round"],
  [B.BIT32_BAND,"bit32.band"],[B.BIT32_BOR,"bit32.bor"],[B.BIT32_BXOR,"bit32.bxor"],
]);

/** Identify original scalar fastcalls whose *rendered* callee must still
 * resolve to the same intrinsic. Used only when the source already emits
 * --!optimize 2: compileExprTempMultRet keeps the one-value fallback even
 * under an unsafe host environment. Never relax one-result user wrappers,
 * an unknown call/pack, or an input compiled without that output mode. */
export function nativeFixedBuiltinTails(ast:Chunk,module:BytecodeModule):ReadonlySet<CallExpression>{
  const result=new Set<CallExpression>();
  if(module.version<9||module.version>14)return result;
  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  const lexical=new Set<Expression>(bindings.flatMap(b=>[...b.reads,...b.writes].map(ref=>ref.node)));
  const build=(id:number)=>{
    const norm=module.prototypes[id],raw=norm&&normalizationSource(norm);
    if(!norm||!raw||raw.instructions.length>50_000)return;
    const rawByPc=new Map(raw.instructions.map(op=>[op.pc,op]));
    const originalPc=new Map(norm.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
    const byCall=new Map<number,number|null>();
    for(const fast of raw.instructions){
      if(!isFastCall(fast.opcode)||!single.has(fast.a)||fast.jumpTarget===undefined)continue;
      // Skip points to the instruction following the fallback CALL.
      const call=rawByPc.get(fast.jumpTarget-1);
      if(call?.opcode!==Opcode.CALL||call.c!==2||call.b===0||call.pc<=fast.pc)continue;
      byCall.set(call.pc,byCall.has(call.pc)?null:fast.a);
    }
    return {originalPc,byCall};
  };
  const paused=new Map<number,ReturnType<typeof build>>();
  const pending:unknown[]=[ast.body],seen=new Set<object>();
  while(pending.length){
    const node=pending.pop();
    if(!node||typeof node!=="object"||seen.has(node))continue;
    if(seen.size>=90_000)return new Set();
    seen.add(node);
    const paren=node as Expression;
    if(paren.kind==="paren"){
      let e=paren.expression;
      while(e.kind==="paren")e=e.expression;
      if(e.kind==="call"&&e.evaluation&&!e.open&&!e.nativeOpenResults&&!e.preserveBoundary&&!e.inlineForIdentity){
        const key=e.callee.kind==="identifier"?e.callee:
          e.callee.kind==="property"&&e.callee.object.kind==="identifier"?e.callee.object:undefined;
        if(key&&!lexical.has(key)&&globals.has(key.name)&&!globalWrites.has(key.name)){
          const name=e.callee.kind==="property"?key.name+"."+e.callee.name:key.name;
          const id=e.evaluation.ownerProtoId;
          if(!paused.has(id))paused.set(id,build(id));
          const ev=paused.get(id),pc=ev?.originalPc.get(e.evaluation.pc);
          const builtin=pc===undefined?undefined:ev?.byCall.get(pc);
          if(builtin!==undefined&&builtin!==null&&single.get(builtin)===name)result.add(e);
        }
      }
    }
    pending.push(...Object.values(node));
  }
  return result;
}
