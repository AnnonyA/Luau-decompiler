import {lineAt} from "../decode/Prototype.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import type { DecodedInstruction } from "../decode/DecodedInstruction.js";
import { Opcode } from "../decode/Opcode.js";
import type { Prototype } from "../decode/Prototype.js";

const registerArithmetic = new Set([Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.DIV, Opcode.MOD]);
const constantArithmetic = new Set([Opcode.ADDK, Opcode.SUBK, Opcode.MULK, Opcode.DIVK, Opcode.MODK]);
const minLength = 512;
const maxPeriod = 128;

export function repeatedArithmeticRegion(
  code: DecodedInstruction[], start: number, proto: Prototype, consumed: ReadonlySet<number>,
): { cycle: DecodedInstruction[]; input: number; written: Set<number>; repeats: number } | undefined {
  if (code.length - start < minLength) return;
  const written = new Set<number>();
  const inputs = new Set<number>();
  for (let period = 1; period <= maxPeriod; period++) {
    const insn = code[start + period - 1]!;
    if (consumed.has(insn.pc)) return;
    if (insn.opcode === Opcode.LOADK || constantArithmetic.has(insn.opcode)) {
      if (proto.constants[insn.constantIndex!]?.kind !== "number") return;
    } else if (insn.opcode !== Opcode.LOADN && !registerArithmetic.has(insn.opcode)) return;

    for (const slot of insn.uses) if (!written.has(slot)) inputs.add(slot);
    written.add(insn.a);
    if (inputs.size > 1 || written.size > 8) return;
    const input = inputs.values().next().value;
    if (input === undefined || !written.has(input) || code[start + period]!.rawWord !== code[start]!.rawWord) continue;

    let length = period;
    while (start + length < code.length) {
      const next = code[start + length]!;
      if (next.rawWord !== code[start + length % period]!.rawWord || consumed.has(next.pc)) break;
      length++;
    }
    const repeats = Math.floor(length / period);
    if (repeats >= 4 && repeats * period >= minLength) {
      return { cycle: code.slice(start, start + period), input, written, repeats };
    }
  }
}

/** The optimizer can produce periodic bytecode from written statements
 * or from a native unroll. Increasing physical lines plus one ordered
 * private-state write per line distinguish the former. */
export function physicalArithmeticLines(
  code:readonly DecodedInstruction[], start:number, length:number, proto:Prototype,input:number,
):DecodedInstruction[][]|undefined{
  if(length<512||length>140_000)return;
  const source=normalizationSource(proto);
  if(!source.lineInfo)return;
  const raw=new Map(source.instructions.map(op=>[op.pc,op]));
  const runs:DecodedInstruction[][]=[];
  let line:number|undefined, prev=-1;
  for(let i=start;i<start+length;i++){
    const op=code[i]!,native=raw.get(op.originalPc??op.pc);
    if(!native||native.rawWord!==op.rawWord||native.aux!==op.aux||native.pc<=prev)return;
    prev=native.pc;
    const l=lineAt(source,native.pc);
    if(l===undefined||l<=0)return;
    if(l!==line){
      if(line!==undefined&&(l<=line||runs.at(-1)!.at(-1)?.a!==input))return;
      runs.push([]);line=l;
    }
    const group=runs.at(-1)!;
    if(group.length>=16||group.at(-1)?.a===input)return;
    group.push(op);
  }
  return runs.length>=64&&runs.at(-1)?.at(-1)?.a===input?runs:undefined;
}
