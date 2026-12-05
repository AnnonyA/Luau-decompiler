import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement, TableField } from "../ast/Ast.js";
import { Opcode as Op } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";
import { isValidIdentifier } from "./Naming.js";

type FunctionDecl = Extract<Statement, { kind: "function-decl" }>;
type FunctionExpr = Extract<Expression, { kind: "function-expr" }>;
type Table = Extract<Expression, { kind: "table" }>;
const SLOT_LIMIT = 6;

function indexReads(bindings: LexicalBinding[]) {
  const map = new Map<Expression, LexicalBinding | null>();
  for (const b of bindings) for (const {node} of b.reads) {
    if (map.has(node) && map.get(node) !== b) map.set(node, null);
    else map.set(node, b);
  }
  return map;
}
function allOwners(bindings: LexicalBinding[]) {
  const map = new Map<Expression | Statement, LexicalBinding[]>();
  for (const b of bindings) for (const ref of [...b.reads, ...b.writes]) {
    const key = ref.declarationRoot ? ref.statement : ref.node;
    if (map.has(key)) map.get(key)!.push(b);
    else map.set(key, [b]);
  }
  return map;
}
function plainEmpty(value: Expression | undefined): value is Table {
  return value?.kind === "table" && value.fields.length === 0 && !!value.nativeTableSite;
}

/** Rejoin the callbacks of a private native table argument. The callee is
 * still read at its existing snapshot point; the exact native packet proves
 * allocation, reserved field order, closure sites and capture bounds. */
export function recoverNativeMetatableClosurePackets(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  if (!raw.prototypes.some(p => p.instructions.some(i => i.opcode === Op.DUPTABLE) &&
    p.constants.some(v => v.kind === "string" && v.value === "setmetatable"))) return ast;
  const tryOne = (): boolean => {
    const before = analyzeBindings(ast.body);
    const readOwners = indexReads(before.bindings);
    for (const b of before.bindings) {
      const decl = b.declaration, owner = b.scope, statements = owner.statements;
      if (decl.kind !== "local" || decl.debugDeclaration || decl.definition?.debugName ||
          decl.names.length !== 1 || decl.values.length !== 1 || b.captured || b.writes.length ||
          b.reads.length < 2 || b.reads.length > SLOT_LIMIT + 1) continue;
      const second = decl.values[0]!;
      if (!plainEmpty(second)) continue;
      const use = b.reads.at(-1)!;
      if (use.scope !== owner || use.statement.kind !== "local" || use.statement.names.length !== 1 || use.statement.values.length !== 1) continue;
      const receive = use.statement;
      const call = receive.values[0]!;
      if (call.kind !== "call" || call.open || call.preserveBoundary || !call.evaluation ||
          call.args.length !== 2 || call.args[1] !== use.node || call.callee.kind !== "identifier") continue;
      const first = call.args[0];
      if (!plainEmpty(first)) continue;
      const callee = readOwners.get(call.callee), snapshot = callee?.declaration;
      if (!callee || callee.scope !== owner || callee.captured || callee.writes.length || callee.reads.length !== 1 ||
          snapshot?.kind !== "local" || snapshot.names.length !== 1 || snapshot.values.length !== 1 ||
          snapshot.debugDeclaration || !snapshot.definition || snapshot.definition.debugName) continue;
      const global = snapshot.values[0]!;
      if (global.kind !== "identifier" || global.name !== "setmetatable" || readOwners.has(global)) continue;
      const from = statements.indexOf(snapshot), to = statements.indexOf(receive);
      if (from < 0 || to - from < 3 || to - from > 2 * SLOT_LIMIT + 5) continue;
      const id = call.evaluation.ownerProtoId, p = raw.prototypes[id], n = normalized.prototypes[id];
      const slot = second.nativeTableSite!.register, firstSite = first.nativeTableSite!, meta = second.nativeTableSite!;
      if (!p || !n || firstSite.ownerProtoId !== id || meta.ownerProtoId !== id ||
          snapshot.definition.prototypeId !== id) continue;
      const origin = (pc: number) => { const op = n.instructions.find(i => i.pc === pc); return op?.originalPc ?? op?.pc; };
      const code = p.instructions, start = code.findIndex(i => i.pc === snapshot.definition!.pc);
      if (start < 0) continue;
      const [load, init, reserve] = code.slice(start, start + 3);
      const name = p.constants[load?.constantIndex ?? -1], keys = p.constants[reserve?.d ?? -1];
      if (load?.opcode !== Op.GETGLOBAL || load.a !== slot - 2 ||
          name?.kind !== "string" || name.value !== "setmetatable" ||
          init?.opcode !== Op.NEWTABLE || init.a !== slot - 1 || init.a !== firstSite.register ||
          init.pc !== firstSite.pc || init.b !== 0 || init.aux !== 0 ||
          reserve?.opcode !== Op.DUPTABLE || reserve.a !== slot || reserve.pc !== meta.pc ||
          keys?.kind !== "table" || keys.keys.length !== b.reads.length - 1 ||
          new Set(keys.keys).size !== keys.keys.length) continue;
      const endpoints = new Set<Statement>([decl]);
      const removedReads = new Set<Expression | Statement>([use.node]);
      const renamedDecls = new Map<FunctionDecl, FunctionExpr>();
      const fields: TableField[] = [];
      let cursor = start + 3;
      let previousAstStore = from;
      for (let j = 0; j < keys.keys.length; j++) {
        const read = b.reads[j]!, store = read.statement;
        if (store.kind !== "assign" || store.targets.length !== 1 || store.values.length !== 1) break;
        const lhs = store.targets[0]!, rhs = store.values[0]!, fn = readOwners.get(rhs);
        const key = lhs.kind === "index" && lhs.key.kind === "literal" ? lhs.key.value : lhs.kind === "property" ? lhs.name : undefined;
        const receiver = lhs.kind === "index" ? lhs.table : lhs.kind === "property" ? lhs.object : undefined;
        const f = fn?.declaration, label = p.constants[keys.keys[j]!];
        if (receiver !== read.node || typeof key !== "string" || !key.startsWith("__") || !isValidIdentifier(key) ||
            label?.kind !== "string" || label.value !== key || !fn || fn.scope !== read.scope ||
            fn.captured || fn.writes.length || fn.reads.length !== 1 ||
            f?.kind !== "function-decl" || !f.local || f.closureIdentity || !f.creationSite ||
            f.creationSite.ownerProtoId !== id) break;
        let at: number;
        if (read.scope === owner) {
          const fAt = statements.indexOf(f);
          at = statements.indexOf(store);
          if (fAt <= from || fAt >= at) break;
          endpoints.add(f);
          endpoints.add(store);
        } else {
          const wrapper = statements.find(s => s.kind === "do" && s.body === read.scope);
          if (!wrapper || wrapper.kind !== "do" || wrapper.body.statements.length !== 2 ||
              wrapper.body.statements[0] !== f || wrapper.body.statements[1] !== store) break;
          at = statements.indexOf(wrapper);
          endpoints.add(wrapper);
        }
        if (at <= previousAstStore || at >= to) break;
        previousAstStore = at;
        const loadKey = code[cursor++], create = code[cursor++];
        if (!loadKey || (loadKey.opcode !== Op.LOADK && loadKey.opcode !== Op.LOADKX) ||
            loadKey.constantIndex !== keys.keys[j] || loadKey.a !== slot + 1 ||
            create?.opcode !== Op.NEWCLOSURE || create.a !== slot + 2 || create.pc !== origin(f.creationSite.pc)) break;
        const child = raw.prototypes[p.childProtoIds[create.d] ?? -1];
        if (!child || child.numUpvalues > 32 || child.debugName !== key ||
            child.numParams !== f.params.length || child.isVararg !== f.isVararg) break;
        const caps = code.slice(cursor, cursor + child.numUpvalues);
        if (caps.length !== child.numUpvalues ||
            caps.some(c => c.opcode !== Op.CAPTURE || c.a > 2 || c.a !== 2 && c.b >= load.a)) break;
        cursor += child.numUpvalues;
        const write = code[cursor++];
        if (write?.opcode !== Op.SETTABLE || write.a !== create.a || write.b !== slot || write.c !== loadKey.a) break;
        const {kind: _, local: __, name: ___, ...rest} = f;
        const expression: FunctionExpr = { ...rest, kind: "function-expr", debugName: key };
        renamedDecls.set(f, expression);
        removedReads.add(read.node);
        removedReads.add(rhs);
        fields.push({name:key, value:expression});
      }
      const invoke = code[cursor];
      if (fields.length !== keys.keys.length || !invoke || (invoke.opcode !== Op.CALL && invoke.opcode !== Op.CALLFB) ||
          invoke.pc !== origin(call.evaluation.pc) || invoke.a !== load.a || invoke.b !== 3 || invoke.c !== 2 ||
          p.locals.some(l => l.register >= slot - 1 && l.register <= slot + 2 &&
            l.startPc < invoke.pc && l.endPc > init.pc) ||
          code.some(i => i.jumpTarget !== undefined && i.jumpTarget > load.pc && i.jumpTarget <= invoke.pc)) continue;
      const segment = statements.slice(from + 1, to);
      if (!endpoints.has(decl) || !segment.includes(decl)) continue;
      const retained = segment.filter(s => !endpoints.has(s));
      if (retained.length > 1 || retained.some(s => {
        // A backing cell may have been displayed later than its native empty
        // allocation. Keep it in place, without moving the global lookup.
        if (s.kind !== "local" || s.names.length !== 1 || s.values.length !== 1 || !plainEmpty(s.values[0])) return true;
        const site = s.values[0].nativeTableSite!;
        const native = code.find(i => i.pc === site.pc);
        return site.ownerProtoId !== id || site.register >= load.a || site.pc >= load.pc ||
          native?.opcode !== Op.NEWTABLE || native.a !== site.register || native.b !== 0 || native.aux !== 0;
      })) continue;
      // When the retained backing allocation was natively *before* the
      // lookup, the staged AST has the two reversed. Put the native lookup
      // back at the call boundary, without recapturing or recreating a cell.
      const backing = retained[0];
      const backingValue = backing?.kind === "local" ? backing.values[0] : undefined;
      const canInlineLookup = backing?.kind === "local" && plainEmpty(backingValue) &&
        backing.names[0] !== global.name && backingValue.nativeTableSite!.pc === code[start - 1]?.pc &&
        !code.some(ins => ins.jumpTarget === load.pc);
      const owners = allOwners(before.bindings);
      for (const inlineLookup of canInlineLookup ? [true, false] : [false]) {
        if (inlineLookup) removedReads.add(call.callee);
        receive.values[0] = {
          ...call, args: [first, {...second, fields}],
          callee: inlineLookup ? {kind: "paren", expression: global} : call.callee,
        };
        const rewriteAt = inlineLookup ? from : from + 1;
        const removed = inlineLookup ? [snapshot, ...segment] : segment;
        statements.splice(rewriteAt, removed.length, ...retained);
        const moved = allOwners(analyzeBindings(ast.body).bindings);
        const identical = (old: LexicalBinding, next: LexicalBinding) =>
          old.declarationIndex === next.declarationIndex && old.name === next.name &&
          (renamedDecls.get(old.declaration as FunctionDecl) ?? old.declaration) === next.declaration;
        const okay = [...owners].every(([node, old]) =>
          removedReads.has(node) ? !moved.has(node) :
          moved.get(node)?.length === old.length && old.every(o => moved.get(node)!.some(next => identical(o,next)))) &&
          [...moved.keys()].every(node => owners.has(node));
        if (okay) return true;
        statements.splice(rewriteAt, retained.length, ...removed);
        receive.values[0] = call;
        if (inlineLookup) removedReads.delete(call.callee);
      }
    }
    return false;
  };
  // Ownership data is recomputed after each successful change.
  for (let matched = 0; matched < 24 && tryOne(); matched++) { /* next packet */ }
  return ast;
}
