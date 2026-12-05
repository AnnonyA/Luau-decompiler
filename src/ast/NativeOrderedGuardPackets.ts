import { analyzeBindings } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement } from "./Ast.js";
import { rewriteBlocks } from "./AstWalk.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";

/** Preserve the source's left-to-right evaluation where native LT/LE uses
 * the opposite operand order. Only an if's once-evaluated test is eligible;
 * moving its already evaluated operand under a loop or lazy guard is not. */
export function recoverNativeOrderedGuardPackets(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const { bindings } = analyzeBindings(ast.body);
  const byDeclaration = new Map(bindings.flatMap(b => b.declaration.kind === "local" &&
    b.declaration.names.length === 1 ? [[b.declaration, b] as const] : []));
  const indices = new Map<number, {original: Map<number, number>; lookup: Map<number, number>; entries: number[]}>();
  const invoke = (code: Opcode) => code === Opcode.CALL || code === Opcode.CALLFB;
  const body = rewriteBlocks(ast.body, block => {
    const out: Statement[] = [];
    for (let i = 0; i < block.statements.length; i++) {
      const saved = block.statements[i]!, next = block.statements[i+1];
      const keep = () => {out.push(saved);};
      if (saved.kind !== "local" || saved.names.length !== 1 || saved.values.length !== 1 ||
          !saved.definition || saved.definition.debugName || saved.debugDeclaration || saved.slotDefinitions ||
          saved.types?.some(Boolean) || saved.syntheticValueSnapshot || saved.syntheticLoopTail ||
          next?.kind !== "if") {keep(); continue;}
      const inverse = next.test.kind === "unary" && next.test.op === "not" ? next.test : undefined;
      let test = inverse?.argument ?? next.test;
      for (let group = 0; group < 8 && test.kind === "paren"; group++) test = test.expression;
      if (test.kind !== "binary" || (test.op !== "<" && test.op !== "<=") ||
          !["call", "method-call", "unary", "binary", "index", "property", "interp", "literal"].includes(test.left.kind) ||
          test.right.kind !== "identifier") {keep(); continue;}
      const earlier = saved.values[0]!;
      if (!["binary", "unary", "call", "method-call", "index", "property"].includes(earlier.kind)) {keep(); continue;}
      const operands: unknown[] = [earlier, test.left];
      let remaining = 200, unsafe = false;
      while (operands.length) {
        if (--remaining < 0) { unsafe = true; break; }
        const value = operands.pop();
        if (!value || typeof value !== "object") continue;
        const candidate = value as Expression;
        if (candidate.kind === "function-expr" || candidate.kind === "call" && candidate.inlineForIdentity) {
          unsafe = true; break;
        }
        operands.push(...Object.values(value));
      }
      if (unsafe) {keep(); continue;}
      const owner = byDeclaration.get(saved);
      if (!owner || owner.captured || owner.writes.length || owner.reads.length !== 1 ||
          owner.reads[0]!.node !== test.right || owner.reads[0]!.declarationRoot) {keep(); continue;}
      const site = test.left.kind === "call" || test.left.kind === "method-call" ? test.left.evaluation : undefined;
      const origin = saved.definition;
      if (site && site.ownerProtoId !== origin.prototypeId) {keep(); continue;}
      const p = raw.prototypes[origin.prototypeId], n = normalized.prototypes[origin.prototypeId];
      if (!p || !n || p.maxStackSize > 205) {keep(); continue;}
      let maps = indices.get(p.id);
      if (!maps) {
        maps = {
          original: new Map(n.instructions.map(ins => [ins.pc, ins.originalPc ?? ins.pc])),
          lookup: new Map(p.instructions.map((ins, idx) => [ins.pc, idx])),
          entries: p.instructions.flatMap(ins => ins.jumpTarget === undefined ? [] : [ins.jumpTarget]),
        };
        indices.set(p.id,maps);
      }
      const from = maps.lookup.get(origin.pc);
      if (from === undefined) {keep(); continue;}
      const def = p.instructions[from]!, line = lineAt(p,def.pc);
      // The first raw use of the staged slot is the comparison. Match the
      // straight-line packet even when the other operand ends in LENGTH,
      // GETTABLEKS, arithmetic, or another non-call opcode.
      let at: number | undefined;
      for (let j = from+1; j < Math.min(from+102,p.instructions.length); j++) {
        const ins = p.instructions[j]!;
        if (ins.uses.includes(origin.register)) {at=j; break;}
        if (ins.defs.includes(origin.register) || ins.jumpTarget !== undefined || ins.opcode === Opcode.RETURN) break;
      }
      const branch = at === undefined ? undefined : p.instructions[at];
      const matching = test.op === "<"
        ? (branch?.opcode === Opcode.JUMPIFLT || branch?.opcode === Opcode.JUMPIFNOTLT)
        : (branch?.opcode === Opcode.JUMPIFLE || branch?.opcode === Opcode.JUMPIFNOTLE);
      if (!def.defs.includes(origin.register) || at === undefined || !branch || !matching ||
          branch.aux !== origin.register || branch.a === origin.register || line === undefined ||
          lineAt(p,branch.pc) !== line || maps.entries.some(pc => pc > def.pc && pc <= branch.pc) ||
          p.locals.some(l => l.register === origin.register && l.startPc <= branch.pc && l.endPc > def.pc)) {keep(); continue;}
      if (site) {
        const right = p.instructions[at-1], rawCall = maps.original.get(site.pc);
        if (!right || right.pc !== rawCall || !invoke(right.opcode) ||
            right.c !== 2 || right.a !== branch.a || lineAt(p,right.pc) !== line) {keep(); continue;}
      }
      // preserveEvaluationOrder is satisfied rather than ignored: the
      // staged initializer remains first, and the native comparator still
      // receives its operands in the same order.
      const replacement: Expression = {
        ...test, op: test.op === "<" ? ">" : ">=", left: earlier, right: test.left, nativeReadOrder: undefined,
      };
      out.push({...next, test: inverse ? {...inverse, argument: replacement} : replacement});
      i++;
    }
    return out.length === block.statements.length ? block : {...block, statements:out};
  });
  return body === ast.body ? ast : {...ast, body};
}
