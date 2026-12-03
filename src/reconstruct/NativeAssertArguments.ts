import { analyzeBindings } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement } from "../ast/Ast.js";
import { BuiltinFunction, Opcode } from "../decode/Opcode.js";
import type { BytecodeModule, Prototype } from "../decode/Prototype.js";

type Call = Extract<Expression, {kind: "call"}>;

function pathIs(proto: Prototype, index: number, name: string): boolean {
  const k = proto.constants[index];
  return k?.kind === "import" && k.path.length === 1 && k.path[0] === name;
}

/** Boolean materialization can reuse one scratch across native assert calls.
 * Reconstruct the comparison as an argument only for the exact built-in
 * dispatch packet: its real fallback still loads assert after the comparison. */
export function recoverNativeAssertArguments(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  const candidates = new Map<number, Set<number>>();
  const rawIndex = new Map<number, Map<number, number>>();
  for (const p of raw.prototypes) {
    const pcs = p.instructions.filter(i => i.opcode === Opcode.FASTCALL2K && i.a === BuiltinFunction.ASSERT);
    if (!pcs.length) continue;
    candidates.set(p.id, new Set(pcs.map(i => i.pc)));
    rawIndex.set(p.id, new Map(p.instructions.map((i, n) => [i.pc,n])));
  }
  if (!candidates.size) return ast;
  const {bindings, globalWrites} = analyzeBindings(ast.body);
  if (["assert", "type", "typeof"].some(n => globalWrites.has(n))) return ast;
  const boundReads = new Set(bindings.flatMap(b => b.reads.map(r => r.node as Expression)));
  const rawPc = (c: Call, i?: number) => {
    const info = c.evaluation;
    const pc = i === undefined ? info?.pc : info?.operandPcs[i];
    if (!info || pc === undefined || pc < 0) return undefined;
    const op = normalized.prototypes[info.ownerProtoId]?.instructions.find(x => x.pc === pc);
    return op?.originalPc ?? op?.pc;
  };
  for (const binding of bindings) {
    const local = binding.declaration;
    if (local.kind !== "local" || local.names.length !== 1 || local.values.length !== 1 ||
        !local.definition || local.definition.debugName || local.debugDeclaration || binding.captured ||
        binding.reads.length !== binding.writes.length + 1 || binding.reads.length > 32) continue;
    const { prototypeId: id, register } = local.definition;
    if (!candidates.has(id) || !rawIndex.has(id)) continue;
    const p = raw.prototypes[id]!, index = rawIndex.get(id)!;
    const byRead = new Map(binding.reads.map(r => [r.statement,r]));
    const edits: Array<{seed: Statement; consumer: Extract<Statement,{kind:"expression-stmt"}>; value: Expression}> = [];
    const scratch = [local, ...binding.writes.map(w => w.statement)];
    for (const seed of scratch) {
      const at = binding.scope.statements.indexOf(seed);
      const consumer = binding.scope.statements[at + 1];
      if (at < 0 || consumer?.kind !== "expression-stmt" || consumer.expression.kind !== "call") break;
      const call = consumer.expression, value = seed.kind === "local" ? seed.values[0] :
        seed.kind === "assign" && seed.targets.length === 1 && seed.values.length === 1 &&
        binding.writes.some(w => w.statement === seed && w.node === seed.targets[0]) ? seed.values[0] : undefined;
      if (!value || value.kind !== "binary" || value.op !== "==" || value.left.kind !== "call" ||
          value.right.kind !== "literal" || typeof value.right.value !== "string" ||
          !byRead.has(consumer) || call.open || call.preserveBoundary ||
          call.evaluation?.ownerProtoId !== id || call.args.length !== 2 || call.args[0] !== byRead.get(consumer)!.node ||
          call.args[1]?.kind !== "literal" || typeof call.args[1].value !== "string" ||
          call.callee.kind !== "identifier" || call.callee.name !== "assert" || boundReads.has(call.callee)) break;
      const test = value.left;
      if (test.open || test.preserveBoundary || test.evaluation?.ownerProtoId !== id ||
          test.callee.kind !== "identifier" || (test.callee.name !== "type" && test.callee.name !== "typeof") ||
          boundReads.has(test.callee) || test.args.length !== 1 || test.args[0]?.kind !== "identifier") break;
      const cmpCallPc = rawPc(test), dispatchPc = rawPc(call);
      if (cmpCallPc === undefined || dispatchPc === undefined) break;
      const pos = index.get(cmpCallPc), end = index.get(dispatchPc);
      if (pos === undefined || end !== pos + 7 || pos < 3) break;
      const [builtIn, copy, callee, typeCall, cmp, no, yes, dispatch, message, assertImport, assertCall] =
        p.instructions.slice(pos-3, end+1);
      if (!typeCall || !cmp || !message || !assertCall) break;
      const comparisonString = p.constants[cmp.constantIndex ?? -1];
      const messageString = p.constants[message.d];
      const typeBuiltin = test.callee.name === "type" ? BuiltinFunction.TYPE : BuiltinFunction.TYPEOF;
      if (builtIn?.opcode !== Opcode.FASTCALL1 || builtIn.a !== typeBuiltin ||
          copy?.opcode !== Opcode.MOVE || copy.a !== typeCall.a + 1 || copy.b !== builtIn.b ||
          callee?.opcode !== Opcode.GETIMPORT || callee.a !== typeCall.a || !pathIs(p,callee.d,test.callee.name) ||
          typeCall.opcode !== Opcode.CALL || typeCall.b !== 2 || typeCall.c !== 2 ||
          builtIn.jumpTarget !== cmp.pc || cmp.opcode !== Opcode.JUMPXEQKS || cmp.a !== typeCall.a ||
          comparisonString?.kind !== "string" || comparisonString.value !== value.right.value ||
          ((cmp.aux ?? 0) >>> 31) !== 0 ||
          no?.opcode !== Opcode.LOADB || no.a !== register || no.b !== 0 || no.c !== 1 ||
          yes?.opcode !== Opcode.LOADB || yes.a !== register || yes.b !== 1 || yes.c !== 0 ||
          cmp.jumpTarget !== yes.pc || no.jumpTarget !== dispatch?.pc ||
          dispatch?.opcode !== Opcode.FASTCALL2K || dispatch.a !== BuiltinFunction.ASSERT || dispatch.b !== register ||
          message.opcode !== Opcode.LOADK || message.a !== register+1 || message.d !== dispatch.aux ||
          messageString?.kind !== "string" || messageString.value !== call.args[1].value ||
          assertImport?.opcode !== Opcode.GETIMPORT || assertImport.a !== register-1 || !pathIs(p,assertImport.d,"assert") ||
          assertCall.opcode !== Opcode.CALL || assertCall.a !== register-1 || assertCall.b !== 3 || assertCall.c !== 1 ||
          dispatch.jumpTarget !== assertCall.pc+assertCall.width ||
          p.instructions.some(i => (i.pc < builtIn.pc || i.pc > assertCall.pc) &&
            i.jumpTarget !== undefined && i.jumpTarget > builtIn.pc && i.jumpTarget <= assertCall.pc) ||
          (seed === local && local.definition.pc !== cmp.pc) ||
          p.locals.some(d => d.register === register && d.startPc <= assertCall.pc && d.endPc > cmp.pc)) break;
      edits.push({seed, consumer, value});
    }
    if (edits.length !== scratch.length) continue;
    for (const {seed, consumer, value} of edits) {
      const at = binding.scope.statements.indexOf(seed);
      const call = consumer.expression as Call;
      binding.scope.statements.splice(at,2,{...consumer,expression:{...call,args:[value,call.args[1]!]}});
    }
  }
  return ast;
}
