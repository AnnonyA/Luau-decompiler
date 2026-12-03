import { analyzeBindings, replaceReferences, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression, Statement } from "../ast/Ast.js";

type Numeric = Extract<Statement,{kind:"numeric-for"}>;

/** A relative index is proved by its negative-bound update using the
 * collection length and by an independent downstream indexing use. This is
 * a descriptive role, not a recovered original spelling or a type cast. */
export function recoverRelativeIndexRoles(ast: Chunk, nativeNames: ReadonlySet<string>): Chunk {
  const returned = ast.body.statements.at(-1);
  if (returned?.kind !== "return" || returned.values.length !== 1) return ast;
  const {bindings, globals, globalWrites} = analyzeBindings(ast.body);
  if (["_G","getfenv","setfenv"].some(k => globals.has(k))) return ast;
  const owners = new Map<Expression, LexicalBinding | null>();
  for (const b of bindings) for (const {node} of [...b.reads,...b.writes]) {
    if (!owners.has(node)) owners.set(node,b);
    else if (owners.get(node) !== b) owners.set(node,null);
  }
  const exportValue = returned.values[0]!;
  const exported = owners.get(exportValue);
  const fn = exportValue.kind === "function-expr" ? exportValue :
    exported && !exported.writes.length ? exported.declaration : undefined;
  if ((fn?.kind !== "function-decl" && fn?.kind !== "function-expr") || fn.params.length < 2) return ast;
  const atom = (v: Expression): Expression => {
    let e=v;
    while(e.kind==="paren") e=e.expression;
    return e;
  };
  const binding = (v: Expression | undefined) => v && owners.get(atom(v));
  const isOne = (v: Expression) => v.kind === "literal" && v.value === 1;
  const formal = (b: LexicalBinding | null | undefined): b is LexicalBinding =>
    !!b && b.declaration === fn && b.scope === fn.body && b.declarationIndex !== undefined && !b.captured;
  const seeds = new Map<LexicalBinding, LexicalBinding>();
  for (const b of bindings) {
    const d = b.declaration, v = d.kind === "local" && d.values.length === 1 && d.names.length === 1 ? d.values[0] : undefined;
    if (b.scope !== fn.body || b.captured || v?.kind !== "unary" || v.op !== "#") continue;
    const source = binding(v.argument);
    if (formal(source) && !source.writes.length) seeds.set(b,source);
  }
  const roles = new Map<LexicalBinding, "index" | "from" | "to">();
  const lengths = new Set<LexicalBinding>();
  const sequences = new Set<LexicalBinding>();
  const loops: Numeric[] = [];
  const collectionLoop: Array<{source: LexicalBinding; iterator: LexicalBinding}> = [];
  const nodes: unknown[] = [fn.body];
  const comparisons: Expression[] = [];
  const allIndices: Array<{owner: LexicalBinding; key: LexicalBinding}> = [];
  let budget=16_000;
  while (nodes.length) {
    if (--budget===0) return ast;
    const raw=nodes.pop();
    if (!raw || typeof raw!=="object") continue;
    const n=raw as Statement | Expression;
    if (n.kind==="function-decl" || n.kind==="function-expr") continue;
    if (n.kind==="numeric-for") loops.push(n);
    if (n.kind==="index") {
      const k=binding(n.key), object=binding(n.table);
      if (k && object) allIndices.push({owner:object,key:k});
    }
    if (n.kind==="binary" && (n.op==="==" || n.op==="~=")) comparisons.push(n);
    if (n.kind==="generic-for" && n.iterators.length===1 && n.iterators[0]?.kind==="call") {
      const call=n.iterators[0], callee=call.callee, source=binding(call.args[0]);
      const iterator=bindings.find(b => b.declaration===n && b.declarationIndex===0);
      if (formal(source) && iterator && !iterator.captured && !iterator.writes.length &&
          call.args.length===1 && callee.kind==="identifier" && callee.name==="ipairs" &&
          !globalWrites.has("ipairs") && !owners.has(callee)) {
        collectionLoop.push({source,iterator});
      }
    }
    nodes.push(...Object.values(raw as object));
  }
  for (const guard of fn.body.statements) {
    if (guard.kind!=="if" || guard.branches.length || guard.alternate || guard.consequent.statements.length!==1 ||
        guard.test.kind!=="binary" || guard.test.op!=="<" || !isOne(guard.test.right)) continue;
    const target=binding(guard.test.left), update=guard.consequent.statements[0]!;
    if (!formal(target)) continue;
    let amount: Expression | undefined;
    if (update.kind==="compound-assign" && update.op==="+" && binding(update.target)===target) amount=update.value;
    if (update.kind==="assign" && update.targets.length===1 && binding(update.targets[0])===target &&
        update.values.length===1 && update.values[0]?.kind==="binary" && update.values[0].op==="+" &&
        binding(update.values[0].left)===target) amount=update.values[0].right;
    if (!amount) continue;
    const offset=atom(amount);
    const length=binding(offset) ?? (offset.kind==="binary"&&offset.op==="+"&&isOne(offset.right)?binding(offset.left):undefined);
    const source=length && seeds.get(length);
    if (!length || !source) continue;
    const ordinal = loops.find(loop => (binding(loop.start)===target || binding(loop.stop)===target) &&
      allIndices.some(({owner,key})=>owner===source && key.declaration===loop));
    const indexed = allIndices.some(({owner,key})=>key===target &&
      (owner===source || owner.scope===fn.body && owner.declaration.kind==="local" &&
        owner.declaration.values.length===1 && owner.declaration.values[0]?.kind==="call" &&
        owner.declaration.values[0].args.length===1 && binding(owner.declaration.values[0].args[0])===source));
    const compared = collectionLoop.some(({source:owner,iterator})=>owner===source &&
      comparisons.some(expr=>expr.kind==="binary" && ((binding(expr.left)===iterator&&binding(expr.right)===target)||
        (binding(expr.right)===iterator&&binding(expr.left)===target))));
    const scanned = loops.some(loop=>binding(loop.stop)===length && isOne(loop.start) &&
      allIndices.some(({owner,key})=>owner===source && key.declaration===loop) &&
      comparisons.some(expr=>expr.kind==="binary" &&
        (binding(expr.left)?.declaration===loop&&binding(expr.right)===target ||
         binding(expr.right)?.declaration===loop&&binding(expr.left)===target)));
    if (!ordinal && !indexed && !compared && !scanned) continue;
    roles.set(target,ordinal ? (binding(ordinal.start)===target ? "from" : "to") : "index");
    lengths.add(length);
    sequences.add(source);
  }
  if (!roles.size || lengths.size!==1 || sequences.size!==1) return ast;
  // A single range endpoint is still a range role, but two different
  // independent relative indexes cannot both claim the same name.
  if (new Set(roles.values()).size !== roles.size) return ast;
  const occupied = new Set([...globals,...bindings.map(b=>b.name)]);
  // Type expressions may contain typeof(local). Do not alter the denoted
  // binding or leave an old spelling behind in opaque annotation text.
  const inTypes = new Set<string>();
  const annotations: unknown[] = [fn];
  let annotationBudget=16_000;
  while (annotations.length) {
    if (--annotationBudget===0) return ast;
    const entry=annotations.pop();
    if (!entry || typeof entry!=="object") continue;
    for (const [key,value] of Object.entries(entry)) {
      if (["types","paramTypes","returnType","genericParams","varargType"].includes(key)) {
        for (const t of Array.isArray(value)?value:[value]) if (typeof t==="string") {
          for (const name of t.match(/[A-Za-z_]\w*/g)??[]) inTypes.add(name);
        }
      } else annotations.push(value);
    }
  }
  const changes = new Map<object,object>(), params = fn.params.slice();
  const rename = (b: LexicalBinding, into: string, pattern: RegExp) => {
    if (b.name===into || nativeNames.has(b.name) || occupied.has(into) || !pattern.test(b.name) ||
        inTypes.has(b.name) || inTypes.has(into) ||
        [...b.reads,...b.writes].some(r=>r.declarationRoot || owners.get(r.node)!==b)) return;
    const d = b.declaration;
    if (d===fn && b.declarationIndex!==undefined) params[b.declarationIndex]=into;
    else if (d.kind==="local" && d.names.length===1) changes.set(d.names,[into]);
    else return;
    occupied.add(into);
    for (const r of [...b.reads,...b.writes]) changes.set(r.node,{...r.node,name:into});
  };
  rename([...sequences][0]!,"array",/^(?:list|items|values|p|arg|a)\d*$/);
  rename([...lengths][0]!,"length",/^(?:count|total|len|n|value)\d*$/);
  for (const [b,r] of roles) rename(b,r,/^(?:total|count|p|arg|value|b|c)\d*$/);
  if (!changes.size) return ast;
  changes.set(fn.params,params);
  return replaceReferences(ast,changes);
}
