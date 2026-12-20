import type { Chunk } from "../ast/Ast.js";
import { cloneAst } from "../ast/AstClone.js";
import { analyzeBindings, type LexicalBinding, type Reference } from "../analysis/Bindings.js";
import { BUILTIN_NAMES } from "../decode/Opcode.js";
import { isValidIdentifier } from "./Naming.js";

/** Hints collected from a live Roblox session (see `scripts/collect-context.luau`). */
export interface RuntimeContext {
  /** In-game name of the ModuleScript / LocalScript. */
  scriptName?: string;
  /** Preferred name for the returned module table (`module` → this). */
  moduleName?: string;
  /** Extra identifier remaps gathered from the executor environment. */
  names?: Record<string, string>;
}

export function parseRuntimeContext(value: unknown): RuntimeContext | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const names =
    raw.names && typeof raw.names === "object" && !Array.isArray(raw.names)
      ? Object.fromEntries(
          Object.entries(raw.names as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined;
  return {
    scriptName: typeof raw.scriptName === "string" ? raw.scriptName : undefined,
    moduleName: typeof raw.moduleName === "string" ? raw.moduleName : undefined,
    names,
  };
}

let builtinRoots: ReadonlySet<string> | undefined;
function knownBuiltinRoots(): ReadonlySet<string> {
  // The printer/presentation pipeline can reconstruct these roots even
  // after the compiler erased the original read (e.g. a folded math.abs).
  return builtinRoots ??= new Set(Object.values(BUILTIN_NAMES).map(path => path.split(".")[0]!));
}

/** Apply hints only to real lexical declarations and their resolved uses.
 * A suggestion may be ignored: it must not overwrite another local, capture
 * an ambient global, change a property name, or alter an annotation. */
export function applyRuntimeContext(ast: Chunk, context: RuntimeContext | false | undefined): Chunk {
  if (!context) return ast;
  const rename = new Map<string, string>();
  const moduleName = context.moduleName ?? context.scriptName;
  if (moduleName && moduleName !== "module" && isValidIdentifier(moduleName)) rename.set("module", moduleName);
  for (const [from, to] of Object.entries(context.names ?? {})) {
    if (isValidIdentifier(from) && isValidIdentifier(to) && from !== to) rename.set(from, to);
  }
  if (!rename.size) return ast;

  const result = cloneAst(ast);
  const before = analyzeBindings(result.body);
  // Require fresh names rather than attempting nonlocal alpha-renaming to
  // make a hint fit. Declarations in disjoint scopes can still shadow one
  // another through their original names.
  const occupied = new Set(knownBuiltinRoots());
  for (const name of before.globals) occupied.add(name);
  for (const binding of before.bindings) occupied.add(binding.name);
  const annotated = annotationNames(result);
  const candidates = new Map<LexicalBinding, {name: string; slot: NameSlot}>();
  const targets = new Map<string, string | null>();
  for (const binding of before.bindings) {
    const name = rename.get(binding.name);
    if (name === undefined || occupied.has(name) || annotated.has(name) || annotated.has(binding.name)) continue;
    const slot = declarationSlot(binding);
    if (!slot) continue; // e.g. the implicit self of method syntax
    candidates.set(binding, {name, slot});
    const previous = targets.get(name);
    targets.set(name, previous === undefined || previous === binding.name ? binding.name : null);
  }

  // An AST node may occur in several places. Stage writes so incompatible
  // uses of a shared declaration or identifier cannot silently win by order.
  const edits = new Map<object, Map<string, string>>();
  const plan = (slot: NameSlot, name: string): boolean => {
    let keys = edits.get(slot.object);
    if (!keys) edits.set(slot.object, keys = new Map());
    const prior = keys.get(slot.key);
    if (prior !== undefined && prior !== name) return false;
    keys.set(slot.key, name);
    return true;
  };
  for (const [binding, {name, slot}] of candidates) {
    if (targets.get(name) === null) { candidates.delete(binding); continue; }
    if (!plan(slot, name)) return ast;
    for (const uses of [binding.reads, binding.writes]) for (const use of uses) {
      if (use.declarationRoot && use.statement.kind === "function-decl") {
        const owner = use.statement;
        if (!plan({object: owner, key: "name"}, name + owner.name.slice(binding.name.length))) return ast;
      } else if (!plan({object: use.node, key: "name"}, name)) return ast;
    }
  }
  if (!edits.size) return ast;
  for (const [object, keys] of edits) for (const [key, value] of keys)
    (object as Record<string, unknown>)[key] = value;

  // Check the graph again after presentation: declarations and all reads,
  // writes, captures, globals and implicit method bindings must still
  // resolve exactly as before (apart from the approved spellings).
  const after = analyzeBindings(result.body);
  if (!sameNames(before.globals, after.globals) || !sameNames(before.globalWrites, after.globalWrites) ||
      before.bindings.length !== after.bindings.length ||
      before.bindings.some((old, i) => {
        const next = after.bindings[i]!;
        return next.name !== (candidates.get(old)?.name ?? old.name) || old.declaration !== next.declaration ||
          old.declarationIndex !== next.declarationIndex || old.scope !== next.scope ||
          old.captured !== next.captured || !sameUses(old.reads, next.reads) || !sameUses(old.writes, next.writes);
      })) return ast;
  return result;
}

interface NameSlot { object: object; key: string }
function declarationSlot(binding: LexicalBinding): NameSlot | undefined {
  const d = binding.declaration, i = binding.declarationIndex;
  switch (d.kind) {
    case "local": case "generic-for":
      return i !== undefined ? {object: d.names, key: String(i)} : undefined;
    case "function-decl":
      if (i !== undefined) return {object: d.params, key: String(i)};
      return d.local && binding.scope !== d.body ? {object: d, key: "name"} : undefined;
    case "function-expr":
      return i !== undefined ? {object: d.params, key: String(i)} : undefined;
    case "numeric-for":
      return {object: d, key: "name"};
  }
}

function sameNames(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(name => b.has(name));
}

function sameUses(a: readonly Reference[], b: readonly Reference[]): boolean {
  return a.length === b.length && a.every((old, i) => {
    const next = b[i]!;
    return old.scope === next.scope && old.statement === next.statement &&
      old.declarationRoot === next.declarationRoot && (old.declarationRoot || old.node === next.node);
  });
}

/** Source-level types can contain a textual typeof(local) which is outside
 * the expression binding analysis. Avoid renaming such locals. */
function annotationNames(root: Chunk): ReadonlySet<string> {
  const names = new Set<string>(), seen = new WeakSet<object>(), pending: object[] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const fields = node as Record<string, unknown>;
    for (const key of Object.keys(fields)) {
      const value = fields[key];
      if (key === "types" || key === "paramTypes" || key === "returnType" || key === "varargType" || key === "genericParams") {
        for (const type of Array.isArray(value) ? value : [value])
          if (typeof type === "string") for (const token of type.match(/[A-Za-z_]\w*/g) ?? []) names.add(token);
      } else if (value && typeof value === "object") pending.push(value);
    }
  }
  return names;
}
