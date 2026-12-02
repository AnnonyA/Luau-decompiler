import type {Block, Chunk, IfStatement, Statement} from '../ast/Ast.js';
import {analyzeBindings, type LexicalBinding} from '../analysis/Bindings.js';

const terminal = (body: readonly Statement[]): boolean => body.at(-1)?.kind === 'return';

/** A split guard can duplicate a complete continuation, including its loop
 * and return. Keep the existing outer copy only when both copies have the
 * same meaning under scope-aware one-to-one binder matching. Never compare
 * by printed names, move closures, or shorten any live branch-local prefix. */
export function recoverCommonTerminalTails(ast: Chunk): Chunk {
  // Cheap structural preflight: most functions have no duplicated multi-
  // statement continuation, so avoid cloning or another binding walk.
  if (!tailCandidates(ast.body).length) return ast;
  const root = structuredClone(ast);
  const {bindings} = analyzeBindings(root.body);
  const owners = new Map<object, LexicalBinding>(), declared = new Map<object, LexicalBinding[]>();
  for (const binding of bindings) {
    for (const ref of [...binding.reads, ...binding.writes]) owners.set(ref.node, binding);
    const peers = declared.get(binding.declaration) ?? [];
    peers.push(binding);
    declared.set(binding.declaration, peers);
  }
  let fuel = 75_000;
  function same(left: unknown, right: unknown, local: Map<LexicalBinding, LexicalBinding>): boolean {
    if (--fuel < 0) return false;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
        left.every((node,index) => same(node,right[index],local));
    }
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return Object.is(left,right);
    const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'function-decl' || a.kind === 'function-expr' || a.syntheticLoopTail || b.syntheticLoopTail) return false;
    if (a.kind === 'identifier') {
      const x = owners.get(a), y = owners.get(b);
      return x ? !!y && (local.get(x) ?? x) === y : !y && a.name === b.name;
    }
    const binds = a.kind === 'local' || a.kind === 'numeric-for' || a.kind === 'generic-for';
    const ignored = new Set(['definition','debugDeclaration','evaluation']);
    if (binds) {
      const x = declared.get(a), y = declared.get(b);
      if (!x || !y || x.length !== y.length ||
          x.some((binding,index) => binding.captured || y[index]!.captured)) return false;
      for (let i = 0; i < x.length; i++) local.set(x[i]!, y[i]!);
      ignored.add('names');
      if (a.kind === 'numeric-for') ignored.add('name');
    }
    const keys = new Set([...Object.keys(a),...Object.keys(b)]);
    for (const key of keys) if (!ignored.has(key) && !same(a[key],b[key],local)) return false;
    return true;
  }
  let changed = false;
  for (const {branch, cut, outside} of tailCandidates(root.body)) {
    if (fuel <= 0) break;
    const body = branch.consequent.statements;
    if (!same(body.slice(cut),outside,new Map())) continue;
    body.splice(cut);
    changed = true;
  }
  return changed ? root : ast;
}

function tailCandidates(root: Block): Array<{branch: IfStatement; cut: number; outside: Statement[]}> {
  const result: Array<{branch: IfStatement; cut: number; outside: Statement[]}> = [];
  const pending: unknown[] = [root];
  for (let budget = 75_000; pending.length && budget > 0; budget--) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    pending.push(...Object.values(node));
    if ((node as Block).kind !== 'block') continue;
    const {statements} = node as Block;
    if (statements.length < 4 || !terminal(statements)) continue;
    for (let index = Math.max(0,statements.length-18); index < statements.length-3; index++) {
      const branch = statements[index]!;
      if (branch.kind !== 'if' || branch.alternate || branch.branches.length) continue;
      const body = branch.consequent.statements;
      if (!terminal(body)) continue;
      const outside = statements.slice(index+1);
      // Very short arms can be clearer as two distinct guard exits.
      if (outside.length > 12 || body.length <= outside.length) continue;
      const cut = body.length - outside.length;
      // Ending the arm before a branch-local cell dies can change weak-table
      // observations even when the continuation never names that cell.
      if (body.slice(0,cut).some(s => s.kind === 'local' || s.kind === 'function-decl')) continue;
      result.push({branch,cut,outside});
    }
  }
  return result.reverse();
}
