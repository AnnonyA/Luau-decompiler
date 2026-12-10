import { decodeCodeStream } from "./DecodedInstruction.js";
import { encodeAd, isFastCall, Opcode } from "./Opcode.js";
import type { Prototype } from "./Prototype.js";

const bodyOps = new Set([Opcode.NOP, Opcode.MOVE, Opcode.LOADK, Opcode.LOADN, Opcode.MUL, Opcode.MULK,
  Opcode.SUB, Opcode.SUBK, Opcode.ADD, Opcode.ADDK, Opcode.NEWCLOSURE, Opcode.CAPTURE,
  Opcode.SETTABLE, Opcode.SETTABLEKS, Opcode.SETTABLEN, Opcode.CLOSEUPVALS]);

const exitOps = new Set([Opcode.MOVE, Opcode.LOADN, Opcode.LOADNIL, Opcode.LOADK, Opcode.LOADKX,
  Opcode.GETIMPORT, Opcode.GETGLOBAL, Opcode.GETTABLE, Opcode.GETTABLEKS, Opcode.GETTABLEN]);

/** A loop's first iteration may choose two literal copies of the same
 * capture packet. Retain one allocation/close per trip and the native
 * step; only the pure selector ceases to branch. */
export function shareCopiedNumericCaptureEntry(proto: Prototype): Prototype {
  const ops = proto.instructions;
  // Bound the amount of downstream structured reconstruction this optional
  // normalization can expose at once; large prototypes keep their old path.
  if (proto.locals.length || proto.feedback.length || ops.length > 3000 || !ops.some(i => i.opcode === Opcode.NEWCLOSURE) ||
      !ops.some((i,n) => i.opcode === Opcode.FORNPREP &&
        (ops[n+1]?.opcode === Opcode.JUMPIF || ops[n+1]?.opcode === Opcode.JUMPIFNOT))) return proto;
  const index = new Map(ops.map((i,n)=>[i.pc,n]));
  const edges = new Map<number, number[]>();
  const pins: [number,number][] = [];
  for (const i of ops) {
    if (i.jumpTarget === undefined) continue;
    const v = edges.get(i.jumpTarget);
    if (v) v.push(i.pc);
    else edges.set(i.jumpTarget,[i.pc]);
    if (isFastCall(i.opcode) || i.opcode === Opcode.FINCONSTRUCT || i.opcode === Opcode.LOADB)
      pins.push([i.pc,i.jumpTarget]);
  }
  let code: Uint32Array | undefined;
  for (const [n,prep] of ops.entries()) {
    const select=ops[n+1];
    if (prep.opcode !== Opcode.FORNPREP || prep.jumpTarget===undefined || !select ||
        (select.opcode!==Opcode.JUMPIF && select.opcode!==Opcode.JUMPIFNOT) ||
        select.jumpTarget===undefined || edges.has(select.pc)) continue;
    const right=index.get(select.jumpTarget);
    if (right===undefined || right < n+6 || right > n+20) continue;
    const skip=ops[right-1]!;
    if (skip.opcode!==Opcode.JUMP || skip.jumpTarget===undefined) continue;
    const left=ops.slice(n+2,right-1);
    const merge=right+left.length;
    if (ops[merge]?.pc!==skip.jumpTarget || !left.some(i=>i.opcode===Opcode.NEWCLOSURE) ||
        !left.some(i=>i.opcode===Opcode.CAPTURE) ||
        !left.every((i,j)=>bodyOps.has(i.opcode) && i.rawWord===ops[right+j]!.rawWord && i.aux===ops[right+j]!.aux)) continue;
    const follow=index.get(prep.jumpTarget);
    if (follow===undefined || follow<=merge || follow>merge+10) continue;
    const rest=ops.slice(merge,follow);
    const latch=rest.find(i=>i.opcode===Opcode.FORNLOOP && i.a===prep.a && i.jumpTarget===select.jumpTarget);
    if (!latch || !rest.slice(0,rest.indexOf(latch)).every(i=>bodyOps.has(i.opcode))) continue;
    const after=ops[follow]!;
    const next=ops[index.get(latch.pc)!+1];
    if (!next) continue;
    if (next!==after && (next.opcode!==Opcode.JUMP || next.jumpTarget!==after.pc)) {
      // The first-trip skip and the physical step may each run the same
      // ordered exit setup. Keep both routes and their lookups intact.
      const nextIdx=index.get(next.pc)!;
      const adapter=ops[follow-1]!, count=follow-nextIdx-1;
      if (count<1 || count>5 || adapter.opcode!==Opcode.JUMP ||
          !ops[follow+count] || adapter.jumpTarget!==ops[follow+count]!.pc ||
          edges.has(adapter.pc) || pins.some(([a,b])=>a<=ops[follow+count-1]!.pc&&b>=next.pc) ||
          !ops.slice(nextIdx,follow-1).every((i,j)=>{
            const other=ops[follow+j]!;
            return exitOps.has(i.opcode)&&i.jumpTarget===undefined&&other.jumpTarget===undefined&&
              i.rawWord===other.rawWord&&i.aux===other.aux&&
              (!j||!edges.has(i.pc)&&!edges.has(other.pc));
          })) continue;
    }
    // The recurrent arm has just the first test and this exact native latch
    // as explicit predecessors. No branch may land in either capture packet.
    if ([...left,skip,...ops.slice(right+1,merge)].some(i=>edges.has(i.pc)) ||
        edges.get(select.jumpTarget)?.length!==2 ||
        !edges.get(select.jumpTarget)?.includes(latch.pc) ||
        pins.some(([first,last])=>first<=ops[merge]!.pc && last>=select.pc)) continue;
    code ??= proto.code.slice();
    code[select.pc]=encodeAd(Opcode.JUMP,0,select.jumpTarget-select.pc-1);
  }
  if (!code) return proto;
  const instructions=decodeCodeStream(code,proto.constants.length);
  for (const [n,i] of instructions.entries()) i.originalPc=ops[n]!.originalPc??i.pc;
  return {...proto,code,instructions};
}
