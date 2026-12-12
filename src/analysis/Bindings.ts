import type { Block, Expression, Statement } from '../ast/Ast.js';

type Identifier = Extract<Expression, {kind:'identifier'}>;
export interface Reference {
  node: Identifier;
  scope: Block;
  statement: Statement;
  /** A function declaration stores its root binding in a string path. */
  declarationRoot?: boolean;
}
export interface LexicalBinding {
  name: string;
  /** Position in a local/iterator/parameter declaration, including duplicates. */
  declarationIndex?: number;
  declaration: Statement | Expression;
  scope: Block;
  depth: number;
  reads: readonly Reference[];
  writes: readonly Reference[];
  captured: boolean;
}

// Most lexical bindings have no subsequent write. Share only the immutable
// empty view; a non-empty list is always private to its owning binding.
const emptyReferences: readonly Reference[] = Object.freeze([]);

/** Resolve identifier nodes, not spellings. Local initializers see the preceding
 * scope; repeat tests see body locals; loop bounds do not see loop variables. */
export function analyzeBindings(
  root: Block, captures?: Map<Block, Set<string>>, assignmentSpellings?: Set<string>,
): { bindings: LexicalBinding[]; globals: Set<string>; globalWrites: Set<string> } {
  return walkBindings(root, captures, assignmentSpellings, true);
}

export type BindingReader = (root: Block) => ReturnType<typeof analyzeBindings>;

/** Share a snapshot across consecutive passes that never mutate the AST or
 * binding analysis. A replacement body starts a new epoch. Do not keep this
 * reader across any in-place rewrite, even if the root object is unchanged. */
export function createReadOnlyBindingEpoch(): BindingReader {
  let previousRoot: Block | undefined;
  let snapshot: ReturnType<typeof analyzeBindings> | undefined;
  return (root) => {
    if (!snapshot || root !== previousRoot) {
      snapshot = analyzeBindings(root);
      previousRoot = root;
    }
    return snapshot;
  };
}

/** The naming pipeline sometimes needs scope resolution but not the
 * reference inventory. Keep the same traversal, recording lexical depth
 * alone when declaring each visible name. */
export function summarizeBindings(root: Block, captures?: Map<Block, Set<string>>): {
  globals: Set<string>; globalWrites: Set<string>;
} {
  const {globals, globalWrites} = walkBindings(root, captures, undefined, false);
  return {globals, globalWrites};
}

/** A root-local presence query uses the same scope resolver, but only marks
 * the nominated declaration identities, never keeping individual references. */
export function usedRootLocals(root: Block, candidates: ReadonlySet<Statement>): ReadonlySet<Statement> {
  const presence: RootLocalPresence = { candidates, last: new Map(), used: new Set(), count: 0 };
  if (candidates.size) walkBindings(root, undefined, undefined, false, presence);
  const used = new Set<Statement>();
  for (const [declaration, index] of presence.last) if (presence.used.has(index)) used.add(declaration);
  return used;
}

interface RootLocalPresence {
  candidates: ReadonlySet<Statement>;
  last: Map<Statement, number>;
  used: Set<number>;
  count: number;
}

function walkBindings(root: Block, captures: Map<Block, Set<string>> | undefined,
  assignmentSpellings: Set<string> | undefined, recordReferences: boolean, presence?: RootLocalPresence,
): { bindings: LexicalBinding[]; globals: Set<string>; globalWrites: Set<string> } {
  const bindings: LexicalBinding[] = [], globals = new Set<string>();
  const globalWrites = new Set<string>();
  // One lookup per reference, independent of lexical nesting. Record each
  // declaration in nested blocks (including duplicate spellings), so leaving
  // a block can restore the declarations it shadowed in reverse order.
  const visible = new Map<string, LexicalBinding | number>();
  const undoNames: string[] = [];
  const undoBindings: (LexicalBinding | number | undefined)[] = [];
  let scopeDepth = 0;
  const functions = [root];
  const declare = (name: string, declaration: Statement | Expression, scope: Block, declarationIndex?: number) => {
    const depth=functions.length-1;
    let binding: LexicalBinding | number = recordReferences
      ? {name,declaration,declarationIndex,scope,depth,reads:emptyReferences,writes:emptyReferences,captured:false}
      : depth;
    if (typeof binding !== "number") bindings.push(binding);
    else if (presence && declaration.kind === 'local' && presence.candidates.has(declaration)) {
      // Nonnegative numbers are ordinary lexical depths; negative ones
      // identify root-local declarations for this presence-only walk.
      binding = -++presence.count;
      // Match a declaration-to-binding map's last entry even if the AST
      // reuses the same declaration object in more than one position.
      presence.last.set(declaration, binding);
    }
    if (scopeDepth !== 0) {
      undoNames.push(name);
      undoBindings.push(visible.get(name));
    }
    visible.set(name,binding);
  };
  const reference = (node: Identifier, scope: Block, statement: Statement, write=false, declarationRoot=false) => {
    const binding = visible.get(node.name);
    if (presence) {
      if (typeof binding === "number" && binding < 0) presence.used.add(binding);
      return;
    }
    if (binding === undefined) {
      globals.add(node.name);
      if (write) globalWrites.add(node.name);
      return;
    }
    const depth = typeof binding === "number" ? binding : binding.depth;
    if (typeof binding !== "number") {
      const key = write ? "writes" : "reads";
      const list = binding[key];
      const ref = {node,scope,statement,declarationRoot};
      if (list === emptyReferences) binding[key] = [ref];
      else (list as Reference[]).push(ref);
      if (functions.length - 1 > depth) binding.captured = true;
    }
    if (functions.length - 1 > depth) {
      // Forward a grandchild's free binding through each enclosing closure.
      // At each boundary this spelling identifies one visible outer binding.
      if (captures) for (let i = functions.length - 1; i > depth; i--) {
        const body = functions[i]!;
        let names = captures.get(body);
        if (!names) captures.set(body, names = new Set());
        if (names.has(node.name)) break;
        names.add(node.name);
      }
    }
  };
  const nested = (body: Block, setup?:()=>void, tail?:()=>void) => {
    const mark = undoNames.length;
    scopeDepth++;
    setup?.();
    walk(body);
    tail?.();
    scopeDepth--;
    while (undoNames.length > mark) {
      const name = undoNames.pop()!;
      const previous = undoBindings.pop();
      if (previous === undefined) visible.delete(name);
      else visible.set(name,previous);
    }
  };
  const expr = (value: Expression, scope: Block, statement: Statement): void => {
    switch(value.kind){
      case 'identifier': reference(value,scope,statement); break;
      case 'unary': expr(value.argument,scope,statement); break;
      case 'binary': expr(value.left,scope,statement);expr(value.right,scope,statement);break;
      case 'call':expr(value.callee,scope,statement);expressions(value.args,scope,statement);break;
      case 'method-call':expr(value.object,scope,statement);expressions(value.args,scope,statement);break;
      case 'property':expr(value.object,scope,statement);break;
      case 'index':expr(value.table,scope,statement);expr(value.key,scope,statement);break;
      case 'table':
        for(let i=0;i<value.fields.length;i++) if(i in value.fields) {
          const field=value.fields[i]!;
          if(field.key)expr(field.key,scope,statement);
          expr(field.value,scope,statement);
        }
        break;
      case 'paren':expr(value.expression,scope,statement);break;
      case 'if-expr':
        expr(value.test,scope,statement);expr(value.consequent,scope,statement);
        for(let i=0;i<value.branches.length;i++) if(i in value.branches) {
          const branch=value.branches[i]!;
          expr(branch.test,scope,statement);expr(branch.value,scope,statement);
        }
        expr(value.alternate,scope,statement);break;
      case 'interp':
        for(let i=0;i<value.parts.length;i++) if(i in value.parts) {
          const part=value.parts[i]!;
          if(part.kind==='expr' && typeof part.value !== 'string')expr(part.value,scope,statement);
        }
        break;
      case 'function-expr':
        functions.push(value.body);nested(value.body,()=>value.params.forEach((p,i)=>declare(p,value,value.body,i)));functions.pop();break;
    }
  };
  const expressions = (items: readonly Expression[], body: Block, statement: Statement):void => {
    // Follow the forEach treatment of sparse expression lists as well.
    for(let i=0;i<items.length;i++)if(i in items)expr(items[i]!,body,statement);
  };
  const target = (value: Expression, body: Block, statement: Statement):void => {
    if(value.kind==='identifier')reference(value,body,statement,true);
    else expr(value,body,statement);
  };
  const walk = (body: Block): void => {
    for(const s of body.statements){
      switch(s.kind){
        case 'local':expressions(s.values,body,s);s.names.forEach((n,i)=>declare(n,s,body,i));break;
        case 'assign':
          expressions(s.values,body,s);
          for (let i = 0; i < s.targets.length; i++) if (i in s.targets) {
            const item = s.targets[i]!;
            // Some motion rules deliberately protect a global spelling even
            // from assignments to a same-spelled local elsewhere.
            if (assignmentSpellings && item.kind === 'identifier') assignmentSpellings.add(item.name);
            target(item,body,s);
          }
          break;
        case 'compound-assign':expr(s.target,body,s);target(s.target,body,s);expr(s.value,body,s);break;
        case 'expression-stmt':expr(s.expression,body,s);break;
        case 'return':expressions(s.values,body,s);break;
        case 'function-decl':
          if(s.local)declare(s.name,s,body);
          else {
            const simple = !/[.:]/.test(s.name);
            if (simple) assignmentSpellings?.add(s.name);
            reference({kind:'identifier',name:s.name.split(/[.:]/)[0]!},body,s,simple,true);
          }
          functions.push(s.body);nested(s.body,()=>{
            if(s.name.includes(':'))declare('self',s,s.body);
            s.params.forEach((n,i)=>declare(n,s,s.body,i));
          });functions.pop();break;
        case 'if':
          expr(s.test,body,s);nested(s.consequent);
          for(let i=0;i<s.branches.length;i++)if(i in s.branches){
            const branch=s.branches[i]!;expr(branch.test,body,s);nested(branch.body);
          }
          if(s.alternate)nested(s.alternate);break;
        case 'while':expr(s.test,body,s);nested(s.body);break;
        case 'repeat':nested(s.body,undefined,()=>expr(s.test,s.body,s));break;
        case 'numeric-for':expr(s.start,body,s);expr(s.stop,body,s);if(s.step)expr(s.step,body,s);nested(s.body,()=>declare(s.name,s,s.body));break;
        case 'generic-for':expressions(s.iterators,body,s);nested(s.body,()=>s.names.forEach((n,i)=>declare(n,s,s.body,i)));break;
        case 'do':nested(s.body);break;
      }
    }
  };
  walk(root);
  return {bindings, globals, globalWrites};
}

/** Colon syntax introduces an implicit binding named `self`. Merely renaming
 * the first parameter's references is not hygienic if that spelling already
 * resolves to another parameter, local or outer binding. Prefer a dot form in
 * that case, rather than changing which object the references address. */
export function canIntroduceImplicitSelf(fn: {params: readonly string[]; body: Block}): boolean {
  const [first, ...rest] = fn.params;
  if (!first || rest.includes("self")) return false;
  if (first === "self") return true;
  const {bindings, globals} = analyzeBindings(fn.body);
  return !globals.has("self") && !bindings.some(binding => binding.name === "self");
}

/** Substitution uses resolved node identity; it cannot capture a same-named
 * parameter or miss a newly added statement/expression container. */
export function replaceReferences<T>(tree: T, replacements: ReadonlyMap<object, object>,
  onReplace?: () => void): T {
  if(!tree || typeof tree!=='object')return tree;
  if(replacements.has(tree as object)) {
    onReplace?.();
    return replacements.get(tree as object) as T;
  }
  if(Array.isArray(tree))return tree.map(value=>replaceReferences(value,replacements,onReplace)) as T;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(tree)) {
    const value = replaceReferences((tree as Record<string, unknown>)[key],replacements,onReplace);
    // Match Object.fromEntries: a data property named __proto__ is not a
    // request to change the result's prototype.
    if (key === "__proto__") {
      Object.defineProperty(result,key,{value,enumerable:true,configurable:true,writable:true});
    } else result[key] = value;
  }
  return result as T;
}

/** Rename only references resolved to parameters outside this body. Seed their
 * declarations before walking so nested local/parameter shadows stay distinct. */
export function renameFreeBindings(body: Block, rename: ReadonlyMap<string, string>): Block {
  const declarations: Statement[] = [...rename.keys()].map(name => ({kind: "local", names: [name], values: []}));
  const root: Block = {kind: "block", statements: [...declarations, ...body.statements]};
  const { bindings } = analyzeBindings(root);
  const replacements = new Map<object, object>();
  for (const binding of bindings) {
    if (!declarations.includes(binding.declaration as Statement)) continue;
    const name = rename.get(binding.name)!;
    for (const reference of [...binding.reads, ...binding.writes]) {
      replacements.set(reference.node, {...reference.node, name});
      const statement = reference.statement;
      if (statement.kind === "function-decl" && !statement.local &&
          statement.name.split(/[.:]/)[0] === binding.name) {
        replacements.set(statement, {...statement, name: name + statement.name.slice(binding.name.length),
          body: renameFreeBindings(statement.body, new Map([...rename].filter(([old]) => !statement.params.includes(old))))});
      }
    }
  }
  return replaceReferences(body, replacements);
}
