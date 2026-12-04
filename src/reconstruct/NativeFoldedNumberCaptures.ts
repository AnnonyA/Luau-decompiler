import {analyzeBindings, replaceReferences} from "../analysis/Bindings.js";
import {ident, type Chunk, type Expression} from "../ast/Ast.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import type {BytecodeModule, Prototype} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

function numberLoaded(proto: Prototype, instruction: DecodedInstruction): number | undefined {
  if (instruction.opcode === Opcode.LOADN) return instruction.d;
  if (instruction.opcode !== Opcode.LOADK && instruction.opcode !== Opcode.LOADKX) return;
  const value = proto.constants[instruction.constantIndex ?? -1];
  if (value?.kind === "number" && Number.isFinite(value.value)) return value.value;
}

/** Optimized Luau may keep a named value-capture slot while folding its only
 * use to a LOADN/LOADK. Recover that use only when both the original slot
 * and the surviving immutable lexical declaration independently prove it.
 * Never guess between equal literals or manufacture a capture on stripped
 * code or across source scopes. */
export function restoreNativeFoldedNumberCaptures(ast: Chunk, raw: BytecodeModule, normalized: BytecodeModule): Chunk {
  const parent = raw.prototypes[raw.mainProtoId], layout = normalized.prototypes[raw.mainProtoId];
  if (!parent?.locals.length || !layout || raw.typesVersion < 2) return ast;
  const root = ast.body, statements = root.statements;
  if (!statements.some(s => s.kind === "function-decl" && s.creationSite?.ownerProtoId === parent.id)) return ast;
  const typedSlots = new Map<number,Uint8Array>();
  for (const childId of parent.childProtoIds) {
    const child = raw.prototypes[childId];
    if (!child?.numUpvalues || child.upvalueNames.length !== child.numUpvalues) continue;
    const slots = nativeUpvalueTypes(child,raw.typesVersion);
    if (slots?.at(-1) === 2) typedSlots.set(childId,slots);
  }
  if (!typedSlots.size) return ast;
  const {bindings} = analyzeBindings(root);
  const byName = new Map<string, typeof bindings>();
  for (const binding of bindings) {
    const list = byName.get(binding.name);
    if (list) list.push(binding);
    else byName.set(binding.name, [binding]);
  }
  const sites = new Map(layout.instructions.map(insn => [insn.pc, insn]));
  const rawIndices = new Map(parent.instructions.map((insn, index) => [insn.pc, index]));
  const statementPositions = new Map(statements.map((s, i) => [s, i]));
  const replacements = new Map<object, object>();
  for (const fn of statements) {
    if (fn.kind !== "function-decl" || !fn.local || fn.creationSite?.ownerProtoId !== parent.id) continue;
    const located: DecodedInstruction | undefined = sites.get(fn.creationSite.pc);
    if (located?.opcode !== Opcode.NEWCLOSURE) continue;
    const index: number | undefined = rawIndices.get(located.originalPc ?? located.pc);
    const creation: DecodedInstruction | undefined = index === undefined ? undefined : parent.instructions[index];
    if (index === undefined || creation?.opcode !== Opcode.NEWCLOSURE) continue;
    const childId: number | undefined = parent.childProtoIds[creation.d];
    const child: Prototype | undefined = childId === undefined ? undefined : raw.prototypes[childId];
    if (!child || !child.numUpvalues || child.upvalueNames.length !== child.numUpvalues) continue;
    const slots = typedSlots.get(child.id);
    if (!slots) continue;
    const last = child.numUpvalues - 1, captures = parent.instructions.slice(index + 1, index + 1 + child.numUpvalues);
    const cap = captures[last]?.capture;
    if (slots[last] !== 2 || cap?.type !== CaptureType.VAL || captures.some(i => i.opcode !== Opcode.CAPTURE)) continue;
    if (child.instructions.some(insn =>
      ((insn.opcode === Opcode.GETUPVAL || insn.opcode === Opcode.SETUPVAL) && insn.b === last) ||
      (insn.capture?.type === CaptureType.UPVAL && insn.capture.source === last))) continue;
    const name = child.upvalueNames[last]!;
    const scopes = parent.locals.filter(l => l.register === cap.source && l.startPc <= creation.pc && creation.pc < l.endPc);
    const scope = scopes.length === 1 ? scopes[0] : undefined;
    const matches = byName.get(name);
    const binding = matches?.length === 1 ? matches[0] : undefined;
    if (!scope || scope.name !== name || !binding || binding.scope !== root || binding.writes.length ||
        binding.declaration.kind !== "local" || binding.declarationIndex === undefined) continue;
    const declaration = binding.declaration, slot = binding.declarationIndex;
    const position = statementPositions.get(declaration);
    if (position === undefined || position >= statementPositions.get(fn)! || declaration.names.length !== declaration.values.length) continue;
    const initializer = declaration.values[slot];
    const definition = declaration.slotDefinitions?.[slot] ?? (declaration.names.length === 1 ? declaration.definition : undefined);
    if (initializer?.kind !== "literal" || typeof initializer.value !== "number" ||
        definition?.prototypeId !== parent.id || definition.register !== cap.source || definition.debugName !== name) continue;
    const writerIndex = rawIndices.get(definition.pc), writer = writerIndex === undefined ? undefined : parent.instructions[writerIndex];
    if (writerIndex === undefined || !writer || writer.a !== cap.source || writer.pc + writer.width !== scope.startPc ||
        !Object.is(numberLoaded(parent, writer), initializer.value)) continue;
    if (parent.instructions.slice(writerIndex + 1).some(insn => insn.pc < scope.endPc &&
      (insn.defs.includes(cap.source) || (insn.capture?.type === CaptureType.REF && insn.capture.source === cap.source)))) continue;

    // A separate original REF cell is still written by the reconstructed
    // closure. Reintroducing the scalar read cannot change its freshness.
    if (!captures.slice(0,last).some((c,i) => c.capture?.type === CaptureType.REF &&
        byName.get(child.upvalueNames[i]!)?.some(b => b.scope === root && b.captured &&
          b.writes.some(w => w.scope === fn.body)))) continue;
    const value = initializer.value;
    if (child.instructions.filter(insn => Object.is(numberLoaded(child, insn), value)).length !== 1) continue;
    const occurrences: Expression[] = [];
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const expr = node as Expression;
      if (expr.kind === "function-expr" || (node as {kind?:string}).kind === "function-decl") return;
      if (expr.kind === "literal" && Object.is(expr.value,value)) {
        occurrences.push(expr);
        return;
      }
      for (const field of Object.values(node)) visit(field);
    };
    visit(fn.body);
    if (occurrences.length === 1) replacements.set(occurrences[0]!, ident(name));
  }
  return replacements.size ? replaceReferences(ast,replacements) : ast;
}
