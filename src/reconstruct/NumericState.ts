import type {Expression} from '../ast/Ast.js';
import type {LexicalBinding} from '../analysis/Bindings.js';

const arithmetic = new Set(['+', '-', '*', '/', '//', '%', '^']);

/** A type invariant, not a value/snapshot proof. Every cell starts numeric;
 * every assignment in every closure must preserve that type. Dependencies are
 * invalidated transitively, so a cycle cannot hide an unknown writer. */
export function numericStateBindings(
  bindings: readonly LexicalBinding[], owners: ReadonlyMap<object,LexicalBinding>,
  immutableNumeric: (expression: Expression) => boolean, spend: () => boolean,
  entryNumbers?:ReadonlySet<LexicalBinding>, conditionalAlternatives=false,
): ReadonlySet<LexicalBinding> {
  const candidates=new Set<LexicalBinding>(),invalid=new Set<LexicalBinding>();
  const dependents=new Map<LexicalBinding,Set<LexicalBinding>>();
  // A read-only snapshot can carry the source cell's type, not its value.
  // Resolve it to the cell only for type dependencies, never to rewrite uses.
  const snapshots=new Map<LexicalBinding,LexicalBinding>();
  for(const binding of bindings) {
    if(!spend())return new Set();
    const d=binding.declaration;
    if(binding.writes.length && entryNumbers?.has(binding))candidates.add(binding);
    else if(d.kind==='local' && binding.writes.length) {
      const value=d.values[binding.declarationIndex!];
      if(value && immutableNumeric(value))candidates.add(binding);
    }
    else if(conditionalAlternatives&&d.kind==='local'&&!binding.writes.length&&!binding.captured) {
      const v=d.values[binding.declarationIndex!];
      const owner=v?.kind==='identifier'?owners.get(v):undefined;
      if(owner&&owner!==binding)snapshots.set(binding,owner);
    }
  }
  function numeric(e:Expression, dependent:LexicalBinding, depth=0):boolean {
    if(!spend() || depth>32)return false;
    if(e.kind==='paren')return numeric(e.expression,dependent,depth+1);
    if(e.kind==='literal')return typeof e.value==='number';
    if(e.kind==='identifier') {
      const owner=owners.get(e);
      let origin=owner,remaining=12;
      while(origin&&snapshots.has(origin)&&remaining-- > 0)origin=snapshots.get(origin);
      if(origin && candidates.has(origin)) {
        let readers=dependents.get(origin);
        if(!readers)dependents.set(origin,readers=new Set());
        readers.add(dependent);return true;
      }
      return immutableNumeric(e);
    }
    if(e.kind==='unary')return e.op==='-' && numeric(e.argument,dependent,depth+1);
    // This is only a type invariant; the condition need not be movable
    // or pure. Any stores made by that condition are checked separately.
    if(conditionalAlternatives&&e.kind==='if-expr')return numeric(e.consequent,dependent,depth+1)&&
      e.branches.every(branch=>numeric(branch.value,dependent,depth+1))&&numeric(e.alternate,dependent,depth+1);
    return e.kind==='binary' && arithmetic.has(e.op) && numeric(e.left,dependent,depth+1) && numeric(e.right,dependent,depth+1);
  }
  for(const binding of candidates)for(const ref of binding.writes) {
    if(!spend())return new Set();
    const s=ref.statement;
    const valid=s.kind==='assign' && s.targets.length===1 && s.values.length===1 &&
      s.targets[0]===ref.node && numeric(s.values[0]!,binding) ||
      s.kind==='compound-assign' && s.target===ref.node && arithmetic.has(s.op) && numeric(s.value,binding);
    if(!valid)invalid.add(binding);
  }
  const pending=[...invalid];
  while(pending.length) {
    if(!spend())return new Set();
    for(const reader of dependents.get(pending.pop()!) ?? []) {
      if(!spend())return new Set();
      if(!invalid.has(reader)){invalid.add(reader);pending.push(reader);}
    }
  }
  for(const binding of invalid)candidates.delete(binding);
  for(const [cell,source] of snapshots){
    if(!spend())return new Set();
    let origin:LexicalBinding|undefined=source,remaining=12;
    while(origin&&snapshots.has(origin)&&remaining-- > 0)origin=snapshots.get(origin);
    if(origin&&candidates.has(origin))candidates.add(cell);
  }
  return candidates;
}
