import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import { ident, type Block, type CallExpression, type Chunk, type Expression, type Statement } from "../ast/Ast.js";
import type { BytecodeModule } from "../decode/Prototype.js";
import { analyzeCallBoundaries } from "../print/CallBoundaries.js";

/** Consolidate repeat call fences without making their original function
 * binding writable. The alias is private to the root invocation and never
 * captured, so VAL versus REF choices for the original stay untouched.
 * Do not add these declarations inside functions that Luau may inline. */
export function placeRootCallAliases(ast: Chunk, raw: BytecodeModule): Chunk {
  const root = raw.prototypes[raw.mainProtoId];
  if (!root || root.maxStackSize > 212) return ast;
  const { bindings, globals } = analyzeBindings(ast.body);
  const existing = new Set([...globals, ...bindings.map(b => b.name)]);
  const byRead = new Map<Expression, CallExpression>();
  const counts = new Map<object, number>();
  const frames = new Map<Block, Block>();
  const stack: Array<[unknown,Block]> = [[ast.body,ast.body]];
  let budget = 220_000;
  while (stack.length) {
    if (--budget < 0) return ast;
    const [node, frame] = stack.pop()!;
    if (!node || typeof node !== "object") continue;
    counts.set(node, (counts.get(node) ?? 0) + 1);
    const n = node as Statement | Expression | Block;
    if (n.kind === "block") frames.set(n, frame);
    if (n.kind === "call" && n.preserveBoundary && !n.inlineForIdentity) {
      let callee = n.callee;
      while (callee.kind === "paren") callee = callee.expression;
      if (callee.kind === "identifier") byRead.set(callee,n);
    }
    for (const [key,value] of Object.entries(n)) {
      const owner = key === "body" && (n.kind === "function-expr" || n.kind === "function-decl") ? n.body : frame;
      stack.push([value,owner]);
    }
  }
  const rootLocals = bindings.filter(b => frames.get(b.scope) === ast.body).length;
  if (rootLocals >= 175 || byRead.size < 4) return ast;
  const presentation = analyzeCallBoundaries(ast.body);
  const before = new Map<Block, Map<Statement, Statement[]>>();
  const changed = new Map<object, object>();
  const snapshot = new Map<Expression,LexicalBinding>();
  let aliases = 0;
  for (const b of bindings) {
    const s = b.declaration;
    if (s.kind !== "function-decl" || !s.local || b.scope === s.body || s.name !== b.name ||
        counts.get(s) !== 1 || b.writes.length || s.isVararg || b.reads.length < 4 ||
        frames.get(b.scope) !== ast.body) continue;
    const groups = new Map<Block, Array<(typeof b.reads)[number]>>();
    for (const r of b.reads) {
      const call = byRead.get(r.node);
      if (!call || counts.get(r.node) !== 1 || counts.get(call) !== 1 ||
          presentation.grouped.has(call) || presentation.direct.has(call) ||
          counts.get(r.scope) !== 1 || frames.get(r.scope) !== ast.body) continue;
      const g = groups.get(r.scope) ?? [];
      g.push(r);
      groups.set(r.scope,g);
    }
    for (const [scope,reads] of groups) {
      if (reads.length < 4 || aliases >= 10 || rootLocals + aliases >= 175) continue;
      const index = new Map(scope.statements.map((s,i)=>[s,i]));
      if (index.size !== scope.statements.length || !reads.every(r => index.has(r.statement))) continue;
      const first = reads.reduce((a,r)=>index.get(a.statement)! <= index.get(r.statement)! ? a : r);
      let name = b.name + "Call";
      for (let n=2; existing.has(name); n++) name = b.name + "Call" + n;
      existing.add(name);
      const source = ident(b.name);
      snapshot.set(source,b);
      const inserts = before.get(scope) ?? new Map<Statement,Statement[]>();
      const existingInserts = inserts.get(first.statement) ?? [];
      existingInserts.push({kind:"local",names:[name],values:[source]},
        {kind:"assign",targets:[ident(name)],values:[ident(name)]});
      inserts.set(first.statement,existingInserts);
      before.set(scope,inserts);
      for (const read of reads) changed.set(read.node,ident(name));
      aliases++;
    }
  }
  if (!aliases) return ast;

  // Keep untouched object identities so a shadowing check can compare the
  // precise original owners of all newly introduced function snapshots.
  const rebuilt = new Map<object,object>();
  function rewrite<T>(value: T): T {
    if (!value || typeof value !== "object") return value;
    const hit = changed.get(value);
    if (hit) return hit as T;
    const was = rebuilt.get(value);
    if (was) return was as T;
    let next: object = value;
    if (Array.isArray(value)) {
      const list = value.map(rewrite);
      if (list.some((x,i)=>x !== value[i])) next = list;
    } else {
      const updates: Record<string,unknown> = {};
      for (const [key,v] of Object.entries(value)) {
        const n = rewrite(v);
        if (n !== v) updates[key] = n;
      }
      const inserts = before.get(value as unknown as Block);
      if (inserts) {
        const block = value as unknown as Block;
        updates.statements = block.statements.flatMap(s => [...(inserts.get(s) ?? []),rewrite(s)]);
      }
      if (Object.keys(updates).length) next = {...value,...updates};
    }
    rebuilt.set(value,next);
    return next as T;
  }
  const result = rewrite(ast);
  const seen = new Set<object>();
  for (const b of analyzeBindings(result.body).bindings) {
    for (const r of b.reads) {
      const orig = snapshot.get(r.node);
      if (!orig) continue;
      if ((rebuilt.get(orig.declaration) ?? orig.declaration) !== b.declaration ||
          orig.declarationIndex !== b.declarationIndex) return ast;
      seen.add(r.node);
    }
  }
  return seen.size === snapshot.size ? result : ast;
}
