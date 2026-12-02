import type {Chunk} from '../ast/Ast.js';
import {analyzeBindings, type LexicalBinding, type Reference} from '../analysis/Bindings.js';
import {isValidIdentifier} from './Naming.js';

interface Rename {
  binding: LexicalBinding;
  next: string;
  write(name: string): void;
}

/** Internal SSA names must start unique. Once all structural and lifetime
 * passes are finished, restore exact debug spellings where reusing a name
 * leaves every declaration, captured cell, use and write bound as before. */
export function restoreDebugShadowNames(ast: Chunk): Chunk {
  const pending: unknown[] = [ast.body];
  let candidate = false, budget = 45_000;
  while (pending.length > 0 && budget-- > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    const node = value as {kind?:string; names?:string[]; definition?:{debugName?:string}};
    if (node.kind === 'local' && suffixed(node.names?.[0], node.definition?.debugName)) {
      candidate = true;
      break;
    }
    for (const child of Object.values(value)) pending.push(child);
  }
  if (!candidate) return ast;
  const baseline = analyzeBindings(ast.body);
  if (baseline.bindings.length > 1500) return ast;
  const changes: Rename[] = [];
  for (const binding of baseline.bindings) {
    const decl = binding.declaration;
    if (decl.kind !== 'local' || binding.declarationIndex !== 0 ||
        decl.names.length !== 1 || decl.syntheticLoopTail || decl.values.some(v=>v.kind==='function-expr')) continue;
    const original = decl.definition?.debugName;
    if (!suffixed(binding.name,original) || !isValidIdentifier(original!)) continue;
    changes.push({binding,next:original!,write(name) {
      decl.names[0] = name;
      for (const ref of [...binding.reads,...binding.writes]) {
        if (ref.declarationRoot && ref.statement.kind === 'function-decl') {
          const separator = ref.statement.name.search(/[.:]/);
          ref.statement.name = name + (separator < 0 ? '' : ref.statement.name.slice(separator));
        } else {
          ref.node.name = name;
        }
      }
    }});
    if (changes.length >= 96) break;
  }
  // The per-binding reference maps compare object identity, not spelling.
  // A function-declaration target path is represented by a fresh synthetic
  // identifier in each analysis; its statement is the persistent identity.
  const refKey = (r: Reference): object => r.declarationRoot ? r.statement : r.node;
  function equivalent(): boolean {
    const current = analyzeBindings(ast.body);
    if (baseline.bindings.length !== current.bindings.length) return false;
    for (let i=0;i<baseline.bindings.length;i++) {
      const a = baseline.bindings[i]!, b = current.bindings[i]!;
      if (a.declaration !== b.declaration || a.declarationIndex !== b.declarationIndex ||
          a.scope !== b.scope || a.captured !== b.captured ||
          a.reads.length !== b.reads.length || a.writes.length !== b.writes.length ||
          a.reads.some((r,index)=>refKey(r)!==refKey(b.reads[index]!)) ||
          a.writes.some((r,index)=>refKey(r)!==refKey(b.writes[index]!))) return false;
    }
    return true;
  }
  let checks = 20;
  function apply(list: Rename[]): void {
    if (list.length === 0 || --checks < 0) return;
    for (const item of list) item.write(item.next);
    if (equivalent()) return;
    for (const item of list) item.write(item.binding.name);
    if (list.length > 1) {
      const half = list.length >>> 1;
      apply(list.slice(0,half));
      apply(list.slice(half));
    }
  }
  apply(changes);
  return ast;
}

function suffixed(current: string|undefined, original: string|undefined): boolean {
  return !!current && !!original && current.startsWith(original) &&
    /^[2-9]\d*$|^1\d+$/.test(current.slice(original.length));
}
