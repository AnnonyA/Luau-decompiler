import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Block, Expression, FunctionDeclaration, FunctionExpression, LocalDeclaration } from "../ast/Ast.js";

export type PrintedFunction = FunctionDeclaration | FunctionExpression;

export interface PrinterBindings {
  isRuntimeFormatArgument: (value: Expression, scalar?: boolean) => boolean;
  constants: ReadonlySet<LocalDeclaration>;
  captures: ReadonlyMap<PrintedFunction, ReadonlySet<string>>;
}

/** Inspect the final AST without changing binding names or capture lifetimes. */
export function analyzePrinterBindings(root: Block, preferConst: boolean, upvalueComments: boolean): PrinterBindings {
  const constants = new Set<LocalDeclaration>();
  const captures = new Map<PrintedFunction, Set<string>>();
  let analysis: ReturnType<typeof analyzeBindings> | undefined;
  const lexical = () => analysis ??= analyzeBindings(root);
  let runtimeArguments: Set<Expression> | undefined;
  const isRuntimeFormatArgument = (value: Expression, scalar = false): boolean => {
    // Both pinned compilers exclude colon calls from builtin folding and
    // inlining. They are opaque string values, but may return multiple
    // results unless the original expression was already scalar.
    let inner=value;
    while(inner.kind==="paren")inner=inner.expression;
    if(inner.kind==="method-call"&&(inner!==value||scalar))return true;
    if (value.kind !== "identifier" && value.kind !== "paren" && value.kind !== "property" &&
        value.kind !== "index" && ((value.kind !== "call" && value.kind !== "method-call") || !scalar)) return false;
    runtimeArguments ??= runtimeFormatArguments(root, lexical());
    return runtimeArguments.has(value);
  };
  const result = { constants, captures, isRuntimeFormatArgument };
  if (!preferConst && !upvalueComments) return result;

  const { bindings } = lexical();
  if (preferConst) {
    const declarations = new Map<LocalDeclaration, LexicalBinding[]>();
    for (const binding of bindings) {
      if (binding.declaration.kind !== "local") continue;
      const group = declarations.get(binding.declaration) ?? [];
      group.push(binding);
      declarations.set(binding.declaration, group);
    }
    for (const [declaration, group] of declarations) {
      const last = declaration.values.at(-1);
      // Match the official parser's const initializer arity check, including
      // its rejection of extra fixed initializers as well as missing ones.
      const enoughValues = declaration.values.length === declaration.names.length ||
        last?.kind === "call" || last?.kind === "method-call" || last?.kind === "vararg";
      if (enoughValues && group.length === declaration.names.length && group.every(binding => binding.writes.length === 0)) {
        constants.add(declaration);
      }
    }
  }

  if (upvalueComments) {
    const owners = new Map<Block, PrintedFunction[]>();
    const visit = (value: unknown, functions: PrintedFunction[]): void => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) {
        value.forEach(child => visit(child, functions));
        return;
      }
      const node = value as { kind?: string };
      if (node.kind === "function-decl" || node.kind === "function-expr") {
        const fn = node as PrintedFunction;
        visit(fn.body, [...functions, fn]);
      } else {
        if (node.kind === "block") owners.set(node as Block, functions);
        Object.values(value).forEach(child => visit(child, functions));
      }
    };
    visit(root, []);
    for (const binding of bindings) {
      if (!binding.captured) continue;
      for (const reference of [...binding.reads, ...binding.writes]) {
        // Every function between declaration and use forwards this upvalue,
        // even when only its descendant actually reads or writes the binding.
        for (const fn of (owners.get(reference.scope) ?? []).slice(binding.depth)) {
          const names = captures.get(fn) ?? new Set<string>();
          names.add(binding.name);
          captures.set(fn, names);
        }
      }
    }
  }
  return result;
}

/** Compiler evidence that a scalar binding cannot propagate a string
 * constant into interpolation. In addition to noninlined formal inputs, a
 * call through an immutable result of the global require is opaque: neither
 * the pinned compiler nor its inliner knows the imported function body.
 * A single AST node may occur in multiple lexical scopes. */
function runtimeFormatArguments(root: Block, {bindings, globals, globalWrites}: ReturnType<typeof analyzeBindings>): Set<Expression> {
  const runtime = new Set<Expression>();
  const ambiguous = new Set<Expression>();
  const owner = new Map<Expression, LexicalBinding | null>();
  for (const binding of bindings) for (const {node} of binding.reads) {
    if (!owner.has(node)) owner.set(node,binding);
    else if (owner.get(node)!==binding) owner.set(node,null);
  }
  const initializer = (binding: LexicalBinding): Expression | undefined => {
    const d=binding.declaration;
    if (d.kind!=="local" || d.names.length!==1 || d.values.length!==1 || binding.writes.length) return;
    let value=d.values[0]!;
    for (let depth=0; depth<8 && value.kind==="paren"; depth++) value=value.expression;
    return value;
  };
  // The pinned builtin folder has no tostring rule, even for constant inputs.
  // Preserve the explicit scalar adjustment: a dynamically replaced global
  // tostring may produce more than one result, even though the default does not.
  if(globals.has("tostring")&&!globalWrites.has("tostring")){
    const visited=new Set<object>();
    const pending:unknown[]=[root];
    while(pending.length){
      const node=pending.pop();
      if(!node||typeof node!=="object"||visited.has(node))continue;
      visited.add(node);
      const e=node as Expression;
      const call=e.kind==="paren"?e.expression:e;
      if(call.kind==="call"){
        const f=call.callee;
        if(f.kind==="identifier"&&f.name==="tostring"&&!owner.has(f))runtime.add(e);
      }
      for(const child of Object.values(node))if(child&&typeof child==="object")pending.push(child);
    }
  }
  const opaqueImports=new Set<LexicalBinding>();
  for (const binding of bindings) {
    const init=initializer(binding);
    if (init?.kind!=="call" || init.callee.kind!=="identifier" || init.callee.name!=="require" ||
        !globals.has("require") || globalWrites.has("require") || owner.has(init.callee)) continue;
    opaqueImports.add(binding);
  }
  // Variadic bodies and functions assigned by a named member declaration
  // are not inlined by the pinned compilers. A member declaration lowers to
  // an assignment, not a function inside a constant table constructor.
  const runtimeFormal=(binding:LexicalBinding):boolean => {
    const fn=binding.declaration;
    return (fn.kind==="function-expr" || fn.kind==="function-decl") && binding.scope===fn.body &&
      (fn.isVararg || (fn.kind==="function-decl" && /[.:]/.test(fn.name))) &&
      binding.writes.length===0 && !globals.has(binding.name);
  };
  for (const binding of bindings) {
    const init=initializer(binding);
    const callee=init?.kind==="call" && init.callee.kind==="identifier" ? owner.get(init.callee) : undefined;
    let receiver=init;
    for(let depth=0;depth<8 && (receiver?.kind==="property" || receiver?.kind==="index" || receiver?.kind==="paren");depth++) {
      receiver=receiver.kind==="property" ? receiver.object : receiver.kind==="index" ? receiver.table : receiver.expression;
    }
    const object = init!==receiver && receiver?.kind==="identifier" ? owner.get(receiver) : undefined;
    const opaqueScalar=(!!callee && opaqueImports.has(callee) && !globals.has(callee.name)) ||
      (!!object && runtimeFormal(object));
    // ConstantFolding.cpp::recordValue and argument inlining both decline
    // written lexical cells, even if an assignment uses a literal string.
    // Correlate actual AST writes; a global name or static table is not proof.
    const target=(binding.writes.length||runtimeFormal(binding)||opaqueScalar)&&
      !globals.has(binding.name)?runtime:ambiguous;
    for (const {node} of binding.reads) target.add(node);
  }
  // A field/method of an opaque formal (or of an immutable import) cannot
  // become a compile-time string. Keep an explicit scalar method result
  // when its ordinary call could otherwise expand multiple values.
  const peel=(e:Expression)=>{while(e.kind==="paren")e=e.expression;return e;};
  const receiver=(e:Expression, depth=0):boolean=>{
    if(depth>8)return false;
    e=peel(e);
    if(e.kind==="property")return receiver(e.object,depth+1);
    if(e.kind==="index")return receiver(e.table,depth+1);
    if(e.kind!=="identifier")return false;
    const bound=owner.get(e);
    if(!bound||bound.writes.length)return false;
    if(runtimeFormal(bound)||opaqueImports.has(bound))return true;
    const init=initializer(bound);
    if(init?.kind!=="if-expr"||init.branches.length||depth>=6)return false;
    const a=peel(init.consequent), b=peel(init.alternate);
    return (a.kind==="literal"&&a.value===null&&receiver(b,depth+1))||
      (b.kind==="literal"&&b.value===null&&receiver(a,depth+1));
  };
  const direct=new Set<object>();
  const pending:unknown[]=[root];
  while(pending.length){
    const value=pending.pop();
    if(!value||typeof value!=="object"||direct.has(value))continue;
    direct.add(value);
    const unknown=value as Expression, e=peel(unknown);
    if(e.kind==="property"&&receiver(e.object)||e.kind==="index"&&receiver(e.table)||
       e.kind==="method-call"&&receiver(e.object))runtime.add(unknown);
    // The compiler folds type/typeof for known constants. An opaque formal
    // or its field is not constant, and an explicit scalar call keeps the
    // same arity if a host supplies a replacement for a global inspection.
    if(unknown!==e&&e.kind==="call"&&e.args.length===1&&!e.open&&
       e.callee.kind==="identifier"&&["type","typeof"].includes(e.callee.name)&&
       globals.has(e.callee.name)&&!globalWrites.has(e.callee.name)&&!owner.has(e.callee)&&
       receiver(e.args[0]!))runtime.add(unknown);

    for(const child of Object.values(value))if(child&&typeof child==="object")pending.push(child);
  }
  for (const node of ambiguous) runtime.delete(node);
  return runtime;
}
