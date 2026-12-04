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
  reads: Reference[];
  writes: Reference[];
  captured: boolean;
}

/** Resolve identifier nodes, not spellings. Local initializers see the preceding
 * scope; repeat tests see body locals; loop bounds do not see loop variables. */
export function analyzeBindings(root: Block, captures?: Map<Block, Set<string>>): { bindings: LexicalBinding[]; globals: Set<string>; globalWrites: Set<string> } {
  const bindings: LexicalBinding[] = [], globals = new Set<string>();
  const globalWrites = new Set<string>();
  const scopes: Map<string, LexicalBinding>[] = [new Map()];
  const functions = [root];
  const declare = (name: string, declaration: Statement | Expression, scope: Block, declarationIndex?: number) => {
    const binding: LexicalBinding = {name,declaration,declarationIndex,scope,depth:functions.length-1,reads:[],writes:[],captured:false};
    bindings.push(binding); scopes.at(-1)!.set(name,binding);
  };
  const reference = (node: Identifier, scope: Block, statement: Statement, write=false, declarationRoot=false) => {
    let binding: LexicalBinding | undefined;
    for (let index = scopes.length - 1; index >= 0; index--) {
      binding = scopes[index]!.get(node.name);
      if (binding) break;
    }
    if (!binding) {
      globals.add(node.name);
      if (write) globalWrites.add(node.name);
      return;
    }
    (write ? binding.writes : binding.reads).push({node,scope,statement,declarationRoot});
    if (functions.length - 1 > binding.depth) {
      binding.captured = true;
      // Forward a grandchild's free binding through each enclosing closure.
      // At each boundary this spelling identifies one visible outer binding.
      if (captures) for (let i = functions.length - 1; i > binding.depth; i--) {
        const body = functions[i]!;
        let names = captures.get(body);
        if (!names) captures.set(body, names = new Set());
        if (names.has(binding.name)) break;
        names.add(binding.name);
      }
    }
  };
  const nested = (body: Block, setup?:()=>void, tail?:()=>void) => {
    scopes.push(new Map()); setup?.(); walk(body); tail?.(); scopes.pop();
  };
  const expr = (value: Expression, scope: Block, statement: Statement): void => {
    const visit=(e:Expression)=>expr(e,scope,statement);
    switch(value.kind){
      case 'identifier': reference(value,scope,statement); break;
      case 'unary': visit(value.argument); break;
      case 'binary': visit(value.left);visit(value.right);break;
      case 'call':visit(value.callee);value.args.forEach(visit);break;
      case 'method-call':visit(value.object);value.args.forEach(visit);break;
      case 'property':visit(value.object);break;
      case 'index':visit(value.table);visit(value.key);break;
      case 'table':value.fields.forEach(f=>{if(f.key)visit(f.key);visit(f.value);});break;
      case 'paren':visit(value.expression);break;
      case 'if-expr':visit(value.test);visit(value.consequent);value.branches.forEach(b=>{visit(b.test);visit(b.value);});visit(value.alternate);break;
      case 'interp':value.parts.forEach(p=>{if(p.kind==='expr' && typeof p.value !== 'string')visit(p.value);});break;
      case 'function-expr':
        functions.push(value.body);nested(value.body,()=>value.params.forEach((p,i)=>declare(p,value,value.body,i)));functions.pop();break;
    }
  };
  const walk = (body: Block): void => {
    for(const s of body.statements){
      const visit=(e:Expression)=>expr(e,body,s);
      const target=(e:Expression)=>e.kind==='identifier'?reference(e,body,s,true):visit(e);
      switch(s.kind){
        case 'local':s.values.forEach(visit);s.names.forEach((n,i)=>declare(n,s,body,i));break;
        case 'assign':s.values.forEach(visit);s.targets.forEach(target);break;
        case 'compound-assign':visit(s.target);target(s.target);visit(s.value);break;
        case 'expression-stmt':visit(s.expression);break;
        case 'return':s.values.forEach(visit);break;
        case 'function-decl':
          if(s.local)declare(s.name,s,body);
          else reference({kind:'identifier',name:s.name.split(/[.:]/)[0]!},body,s,!/[.:]/.test(s.name),true);
          functions.push(s.body);nested(s.body,()=>{
            if(s.name.includes(':'))declare('self',s,s.body);
            s.params.forEach((n,i)=>declare(n,s,s.body,i));
          });functions.pop();break;
        case 'if':visit(s.test);nested(s.consequent);s.branches.forEach(b=>{visit(b.test);nested(b.body);});if(s.alternate)nested(s.alternate);break;
        case 'while':visit(s.test);nested(s.body);break;
        case 'repeat':nested(s.body,undefined,()=>expr(s.test,s.body,s));break;
        case 'numeric-for':visit(s.start);visit(s.stop);if(s.step)visit(s.step);nested(s.body,()=>declare(s.name,s,s.body));break;
        case 'generic-for':s.iterators.forEach(visit);nested(s.body,()=>s.names.forEach((n,i)=>declare(n,s,s.body,i)));break;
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
export function replaceReferences<T>(tree: T, replacements: ReadonlyMap<object, object>): T {
  if(!tree || typeof tree!=='object')return tree;
  const hit=replacements.get(tree as object);
  if(hit!==undefined)return hit as T;
  if(Array.isArray(tree))return tree.map(value=>replaceReferences(value,replacements)) as T;
  // Copy the same enumerable own entries without allocating two arrays and
  // a pair object per property. AST rewrites still get independent nodes.
  const from=tree as Record<string,unknown>, copy:Record<string,unknown>={};
  for(const key of Object.keys(from)){
    const value=replaceReferences(from[key],replacements);
    if(key==="__proto__")Object.defineProperty(copy,key,{value,writable:true,enumerable:true,configurable:true});
    else copy[key]=value;
  }
  return copy as T;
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
