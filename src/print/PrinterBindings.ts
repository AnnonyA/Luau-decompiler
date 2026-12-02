import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Block, Expression, FunctionDeclaration, FunctionExpression, LocalDeclaration } from "../ast/Ast.js";

const numericMathResults = new Set(["abs","acos","asin","atan","atan2","ceil","clamp","cos",
  "cosh","deg","exp","floor","fmod","frexp","ldexp","lerp","log","log10","max","min","modf","pow",
  "rad","round","sign","sin","sinh","sqrt","tan","tanh"]);

export type PrintedFunction = FunctionDeclaration | FunctionExpression;

export interface PrinterBindings {
  isRuntimeFormatArgument: (value: Expression) => boolean;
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
  let lexicalReads: Set<Expression> | undefined;
  const isRuntimeFormatArgument = (value: Expression): boolean => {
    while(value.kind==="paren") value=value.expression;
    if(value.kind==="identifier"){
      runtimeArguments ??= runtimeFormatArguments(lexical());
      return runtimeArguments.has(value);
    }
    if(value.kind!=="call")return false;
    let callee=value.callee;
    while(callee.kind==="paren")callee=callee.expression;
    const root = callee.kind==="identifier" ? callee : callee.kind==="property" &&
      callee.object.kind==="identifier" ? callee.object : undefined;
    if(!root)return false;
    lexicalReads ??= new Set(lexical().bindings.flatMap(b=>b.reads.map(r=>r.node)));
    if(lexicalReads.has(root)||!lexical().globals.has(root.name))return false;
    // Recognized builtin constant-folds are numeric or fail to fold; a
    // host replacement cannot become an AST local literal in the compiler.
    if(callee.kind==="property")return root.name==="math"&&numericMathResults.has(callee.name);
    return root.name==="tonumber"||root.name==="select"&&value.args[0]?.kind==="literal"&&value.args[0].value==="#";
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

/** An immutable parameter of a colon method or variadic function has no
 * constant initializer, and Luau cannot inline the caller's argument into
 * that function. A single AST node may occur in multiple lexical scopes. */
function runtimeFormatArguments({bindings, globals}: ReturnType<typeof analyzeBindings>): Set<Expression> {
  const runtime = new Set<Expression>();
  const ambiguous = new Set<Expression>();
  for (const binding of bindings) {
    const fn = binding.declaration;
    const parameter = (fn.kind === "function-expr" || fn.kind === "function-decl") &&
      binding.scope === fn.body && (fn.isVararg || (fn.kind === "function-decl" && fn.name.includes(":")));
    const target = parameter && !binding.writes.length && !globals.has(binding.name) ? runtime : ambiguous;
    for (const {node} of binding.reads) target.add(node);
  }
  for (const node of ambiguous) runtime.delete(node);
  return runtime;
}
