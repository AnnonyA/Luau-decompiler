import type { BytecodeModule } from "../decode/Prototype.js";
import { Opcode } from "../decode/Opcode.js";
import type { Chunk, Expression, Statement } from "../ast/Ast.js";
import { mapChildExpressions, rewriteBlocks } from "../ast/AstWalk.js";

type Return = Extract<Statement, {kind: "return"}>;
type Guard = Extract<Statement, {kind: "if"}>;

/** Restore a scalar return choice when native branches fill the final
 * return slot across disjoint arms. Do not combine independent guard returns. */
export function recoverNativeBranchReturnSelect(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const lanes = new Map<number, Set<number>>();
  for (const p of raw.prototypes) {
    const instructions = p.instructions;
    if (!p.lineInfo || instructions.length < 8 || instructions.length > 512) continue;
    const exits = new Set<number>();
    for (let n = 1; n < instructions.length; n++) {
      const exit = instructions[n]!, seed = instructions[n - 1]!;
      if (exit.opcode !== Opcode.RETURN || exit.b !== 2 || seed.opcode !== Opcode.LOADB ||
          seed.a !== exit.a || seed.b !== 0 || seed.c !== 0) continue;
      // A real incoming edge carries an already-materialized boolean
      // across another fixed return, skipping the fallback load.
      if (instructions.some((jump, i) => {
        const producer = instructions[i - 1];
        return jump.opcode === Opcode.JUMPIFEQ && jump.jumpTarget === exit.pc &&
          producer?.opcode === Opcode.LOADB && producer.c === 0 && producer.a === exit.a &&
          instructions.slice(i + 1, n - 1).some(other =>
            other.opcode === Opcode.RETURN && other.a === exit.a && other.b === 2);
      })) exits.add(exit.pc);
    }
    if (exits.size) lanes.set(p.id, exits);
  }
  if (!lanes.size) return ast;

  const arm = (s: Statement | undefined): [Guard, Return] | undefined => {
    if (s?.kind !== "if" || s.alternate || s.branches.length || s.consequent.statements.length !== 1) return;
    const end = s.consequent.statements[0];
    if (end?.kind === "return" && end.values.length === 1) return [s, end];
  };
  const fixed = (expr: Expression): boolean => {
    if (expr.kind === "call" || expr.kind === "method-call" || expr.kind === "vararg") return false;
    let noClosure = true;
    const visit = (node: Expression): Expression => {
      if (node.kind === "function-expr") noClosure = false;
      else mapChildExpressions(node, visit);
      return node;
    };
    visit(expr);
    return noClosure;
  };
  const nativePc = (site: NonNullable<Return["nativeReturn"]>): number | undefined => {
    const i = normalized.prototypes[site.prototypeId]?.instructions.find(insn => insn.pc === site.pc);
    return i?.originalPc ?? i?.pc;
  };
  const body = rewriteBlocks(ast.body, b => {
    const outer = arm(b.statements.at(-3)), middle = arm(b.statements.at(-2)), tail = b.statements.at(-1);
    if (!outer || !middle || tail?.kind !== "return" || tail.values.length !== 1) return b;
    const [first, yes] = outer, [second, maybe] = middle;
    const left = yes.values[0]!, right = maybe.values[0]!, fallback = tail.values[0]!;
    if (yes.nativeReturn || !maybe.nativeReturn || !tail.nativeReturn ||
        maybe.nativeReturn.prototypeId !== tail.nativeReturn.prototypeId ||
        fallback.kind !== "literal" || fallback.value !== false ||
        !fixed(left) || !fixed(right) || !fixed(first.test) || !fixed(second.test)) return b;
    const id = tail.nativeReturn.prototypeId, last = nativePc(tail.nativeReturn), after = nativePc(maybe.nativeReturn);
    if (last === undefined || after === undefined || !lanes.get(id)?.has(last)) return b;
    const p = raw.prototypes[id]!;
    const ret = p.instructions.find(i => i.pc === after);
    const fallbackRet = p.instructions.find(i => i.pc === last);
    if (!ret || !fallbackRet || ret.opcode !== Opcode.RETURN || ret.a !== fallbackRet.a ||
        ret.b !== 2 || after >= last || !p.instructions.some(i =>
          i.pc < after && i.opcode === Opcode.JUMPIFEQ && i.jumpTarget === last)) return b;
    const value: Expression = {kind: "if-expr", test: first.test, consequent: left,
      branches: [{test: second.test, value: right}], alternate: fallback, nativeExplicitChoice: true};
    return {...b, statements: [...b.statements.slice(0, -3), {...tail, values: [value]}]};
  });
  return body === ast.body ? ast : {...ast, body};
}
