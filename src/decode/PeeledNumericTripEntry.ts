import { decodeCodeStream, type DecodedInstruction } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

/** The first numeric iteration can peel a multiply and a primitive
 * selector from the native step. Route it through the same copy only
 * when the step's numeric truth and its entire adapter are proved. */
export function sharePeeledNumericTripEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  if (proto.locals.length || proto.feedback.length || ops.length > 1500 ||
      !ops.some(i => i.opcode === Opcode.FORNPREP)) return proto;
  const byPc = new Map(ops.map((i,n)=>[i.pc,n]));
  const at = (pc:number|undefined) => pc === undefined ? undefined : ops[byPc.get(pc)??-1];
  const pinned = ops.flatMap(i => i.jumpTarget !== undefined &&
    (isFastCall(i.opcode) || i.opcode === Opcode.LOADB || i.opcode === Opcode.FINCONSTRUCT)
    ? [[i.pc,i.jumpTarget] as const] : []);
  const covered = (i: DecodedInstruction) => pinned.some(([lo,hi])=>lo<=i.pc&&i.pc<=hi);
  const same = (a:DecodedInstruction,b:DecodedInstruction) => a.rawWord===b.rawWord&&a.aux===b.aux;
  const numeric = (i:DecodedInstruction) => i.opcode===Opcode.LOADN ||
    i.opcode===Opcode.LOADK && proto.constants[i.constantIndex??-1]?.kind==="number";
  for (let n=0;n+5<ops.length;n++) {
    const [prep,factor,multiply,chosen,copy,test]=ops.slice(n,n+6);
    if (prep?.opcode!==Opcode.FORNPREP || !factor || !multiply || !chosen || !copy || !test ||
        prep.jumpTarget===undefined || !numeric(factor) || !numeric(copy) ||
        multiply.opcode!==Opcode.MUL || multiply.b!==prep.a+2 || multiply.c!==factor.a || multiply.a===factor.a ||
        chosen.opcode!==Opcode.MOVE || chosen.b!==prep.a+1 || chosen.a===chosen.b ||
        test.opcode!==Opcode.JUMPIFNOT || test.a!==chosen.a || copy.a===chosen.a ||
        [factor.a,multiply.a,chosen.a,copy.a].some(r=>r>=prep.a&&r<=prep.a+2) ||
        [prep,factor,multiply,chosen,copy,test].some(covered) ||
        ops.some(op=>op.jumpTarget===factor.pc)) continue;
    const paired=ops.slice(n+6,n+125).filter(i=>i.opcode===Opcode.FORNLOOP&&i.a===prep.a&&
      i.jumpTarget!==undefined&&i.jumpTarget>i.pc&&i.jumpTarget<prep.jumpTarget!);
    if (paired.length!==1) continue;
    const recurrent=at(paired[0]!.jumpTarget);
    if (!recurrent) continue;
    const [again, calc, guardInput, guard, go]=ops.slice(byPc.get(recurrent.pc)!,byPc.get(recurrent.pc)!+5);
    if (!again || !calc || !guardInput || !guard || !go || !same(again,factor)||!same(calc,multiply)||!same(guardInput,chosen)||
        guard.opcode!==test.opcode || guard.a!==test.a || guard.jumpTarget!==test.pc ||
        go.opcode!==Opcode.JUMP || go.jumpTarget!==copy.pc || [again,calc,guardInput,guard,go].some(covered)) continue;
    // FORNPREP establishes a numeric step for any path entering its body.
    // Lua numbers, including zero, are truthy; the inserted guard takes
    // the plain JMP to the exact literal copy already used by entry.
    const offset=recurrent.pc-factor.pc-1;
    if (offset<0||offset>32767) continue;
    const code=proto.code.slice();code[factor.pc]=encodeAd(Opcode.JUMP,0,offset);
    const instructions=decodeCodeStream(code,proto.constants.length);
    for(const [i,op] of instructions.entries())op.originalPc=ops[i]!.originalPc??op.pc;
    return {...proto,code,instructions};
  }
  return proto;
}
