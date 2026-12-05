import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Block, CallExpression, Expression, Statement } from "../ast/Ast.js";

export interface CallBoundaryPresentation {
  grouped: ReadonlySet<CallExpression>;
  direct: ReadonlySet<CallExpression>;
}

/** Calls whose final source cannot reveal an inlineable literal to Luau.
 *
 * Compiler.cpp::getFunctionExpr follows immutable local initializers, groups
 * and fields of a local table constructor. It never resolves an unknown
 * runtime value into an AST function. For these calls a grouping alone keeps
 * Builtins.cpp::getBuiltin from adding a new builtin optimization. Calls that
 * might reveal a literal retain the stronger constant-boolean boundary.
 *
 * This is a printer-only decision on the final lexical scopes. It neither
 * removes the bytecode boundary metadata nor assumes the callee is pure.
 */
export function analyzeCallBoundaries(body: Block): CallBoundaryPresentation {
  const calls: CallExpression[] = [];
  const openResultPositions = new Set<CallExpression>();
  const argumentTails: Array<{parent: CallExpression; child: CallExpression}> = [];
  const markOpen = (tail: Expression | undefined) => {
    if (tail?.kind === "call") openResultPositions.add(tail);
  };
  const occurrences = new Map<CallExpression,number>();
  const functionOccurrences = new Map<object,number>();
  const pending: unknown[] = [body];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    const node = value as {kind?: string};
    if(node.kind==="function-decl"||node.kind==="function-expr")
      functionOccurrences.set(node,(functionOccurrences.get(node)??0)+1);
    if (node.kind === "call") {
      const call = value as CallExpression;
      if (call.preserveBoundary && !call.inlineForIdentity) {
        calls.push(call);
        occurrences.set(call,(occurrences.get(call)??0)+1);
      }
      const child = call.args.at(-1);
      if (child?.kind === "call") argumentTails.push({parent: call, child});
    } else if (node.kind === "return") {
      markOpen((value as Extract<Statement, {kind: "return"}>).values.at(-1));
    } else if (node.kind === "method-call") {
      markOpen((value as Extract<Expression, {kind: "method-call"}>).args.at(-1));
    } else if (node.kind === "table") {
      const field = (value as Extract<Expression, {kind: "table"}>).fields.at(-1);
      if (field && field.name === undefined && field.key === undefined) markOpen(field.value);
    }
    pending.push(...Object.values(value));
  }
  const grouped = new Set<CallExpression>();
  if (!calls.length) return {grouped, direct: new Set()};

  const references = new Map<Expression, LexicalBinding | null>();
  const {bindings, globals, globalWrites} = analyzeBindings(body);
  // Luau's FenvVisitor disables literal inlining for the entire chunk when
  // either name resolves to a global. A same-named parameter has no effect.
  const usesFunctionEnvironment = globals.has("getfenv") || globals.has("setfenv");
  for (const binding of bindings) {
    for (const {node} of binding.reads) {
      // Reused AST nodes must not turn two lexical bindings into one proof.
      if (globals.has(binding.name) || (references.has(node) && references.get(node) !== binding)) references.set(node, null);
      else references.set(node, binding);
    }
  }
  const ungroup = (expression: Expression): Expression => {
    while (expression.kind === "paren") expression = expression.expression;
    return expression;
  };
  const initializer = (binding: LexicalBinding): Expression | undefined =>
    binding.declaration.kind === "local" && binding.writes.length === 0
      ? binding.declaration.values[binding.declarationIndex ?? -1] : undefined;

  const canRevealLiteral = (expression: Expression, seen: Set<LexicalBinding>): boolean => {
    expression = ungroup(expression);
    switch (expression.kind) {
      case "function-expr": return !expression.isVararg;
      case "identifier": {
        const binding = references.get(expression);
        if (binding === null) return true;
        if (!binding || binding.writes.length) return false;
        if (seen.has(binding) || seen.size >= 128) return true;
        const declaration = binding.declaration;
        if (declaration.kind === "function-decl") {
          // Parameter bindings point at the same function declaration, but
          // only the outer local binding has its literal as an initializer.
          return declaration.local && binding.scope !== declaration.body && !declaration.isVararg;
        }
        const value = initializer(binding);
        return !!value && canRevealLiteral(value, new Set(seen).add(binding));
      }
      case "property": {
        const object = ungroup(expression.object);
        if (object.kind !== "identifier") return false;
        const binding = references.get(object);
        if (binding === null) return true;
        if (!binding) return false;
        const value = initializer(binding);
        const table = value && ungroup(value);
        if (table?.kind !== "table") return false;
        // tryIndexConstantTable only follows an initializer entry. Later
        // stores and positional fields cannot introduce a named AST literal.
        // Keep every possible matching key, including computed keys.
        return !usesFunctionEnvironment && table.fields.some(field => {
          const couldMatch = field.name === expression.name || (field.key !== undefined &&
            (field.key.kind !== "literal" || field.key.value === expression.name));
          if (!couldMatch) return false;
          const entry = ungroup(field.value);
          return !(entry.kind === "call" || entry.kind === "method-call" || entry.kind === "literal" ||
            (entry.kind === "function-expr" && entry.isVararg));
        });
      }
      default: return false;
    }
  };
  for (const call of calls) {
    if (!canRevealLiteral(call.callee, new Set())) grouped.add(call);
  }
  // getBuiltin cannot reinterpret a literal. When compileFunction also
  // excludes inlining, an immutable binding to it needs no callee fence.
  const nonInlineableLiteral = (expression: Expression, seen: Set<LexicalBinding>): boolean => {
    expression = ungroup(expression);
    if (expression.kind === "function-expr") return expression.isVararg || usesFunctionEnvironment;
    if (expression.kind !== "identifier") return false;
    const binding = references.get(expression);
    if (!binding || binding.writes.length || seen.has(binding) || seen.size >= 32) return false;
    const declaration = binding.declaration;
    if (declaration.kind === "function-decl")
      return declaration.local && binding.scope !== declaration.body && (declaration.isVararg || usesFunctionEnvironment);
    const value = initializer(binding);
    return !!value && nonInlineableLiteral(value, new Set(seen).add(binding));
  };
  const direct = new Set(calls.filter(call => ungroup(call.callee).kind === "identifier" && nonInlineableLiteral(call.callee, new Set())));
  // Both pinned compilers refuse to inline an open return. The compiler
  // only narrows a direct local callee to one result after proving all its
  // returns scalar. An explicit non-scalar return defeats that proof.
  const packets=new Map<Block,boolean>();
  function hasExplicitPacket(body:Block):boolean {
    const cached=packets.get(body);
    if(cached!==undefined)return cached;
    const pending:unknown[]=[body];
    let budget=20_000;
    while(pending.length&&budget-->0){
      const value=pending.pop();
      if(!value||typeof value!=="object")continue;
      const n=value as Statement|Expression;
      if(n.kind==="function-decl"||n.kind==="function-expr")continue;
      if(n.kind==="return"&&n.values.length!==1){packets.set(body,true);return true;}
      pending.push(...Object.values(value));
    }
    packets.set(body,false);
    return false;
  }
  function localLiteralPacket(expression:Expression,seen:Set<LexicalBinding>):boolean {
    const e=ungroup(expression);
    if(e.kind==="function-expr")return hasExplicitPacket(e.body);
    if(e.kind!=="identifier")return false;
    const binding=references.get(e);
    if(!binding||binding.writes.length||seen.has(binding)||seen.size>=32)return false;
    const decl=binding.declaration;
    if(decl.kind==="function-decl")
      return decl.local&&binding.scope!==decl.body&&hasExplicitPacket(decl.body);
    const value=initializer(binding);
    return !!value&&localLiteralPacket(value,new Set(seen).add(binding));
  }
  // Both compiler resolvers stop at computed indexes and call results. They
  // also reject written locals. Immutable aliases may reach those values,
  // but fixed-arity parameters are deliberately not runtime proofs: when the
  // enclosing function is inlined, compileInlinedCall substitutes argument
  // initializers and analyzes its builtins again.
  // The pinned inliner only substitutes calls inside this compiled AST.
  // A closure used solely as a direct module return has no AST call site
  // from which a constant renderer or a builtin table can be supplied.
  // For literal fields of an immutable module table, a direct returned
  // table local is escaped in both pinned compilers. tryIndexConstantTable
  // then cannot extract a literal callback even at a same-chunk call site.
  // Do not follow function-valued aliases or intermediate table expressions.
  const exported=new Set<object>();
  const moduleReturn=body.statements.at(-1);
  if(moduleReturn?.kind==="return")for(const value of moduleReturn.values){
    const e=ungroup(value);
    if(e.kind==="function-expr"){if(functionOccurrences.get(e)===1)exported.add(e);continue;}
    if(e.kind!=="identifier")continue;
    const b=references.get(e);
    if(!b||b.scope!==body||b.writes.length||!b.reads.some(read=>read.node===e&&read.statement===moduleReturn))continue;
    const declaration=b.declaration;
    const initialized=initializer(b);
    const init=initialized&&ungroup(initialized);
    if(declaration.kind==="local"&&declaration.names.length===1&&declaration.values.length===1&&init?.kind==="table"){
      // A named member store is not an initializer entry at all; it also
      // marks this table mutable in the same compiler scan.
      for(const read of b.reads){
        const stmt=read.statement;
        if(read.declarationRoot&&read.scope===body&&stmt.kind==="function-decl"&&!stmt.local&&
          stmt.name.startsWith(b.name+".")&&stmt.name.split(".").length===2&&
          functionOccurrences.get(stmt)===1)exported.add(stmt);
      }
      for(const field of init.fields){
        if(field.list||!(field.name!==undefined||field.key?.kind==="literal"&&typeof field.key.value==="string"))continue;
        const f=ungroup(field.value);
        if(f.kind==="function-expr"&&functionOccurrences.get(f)===1)exported.add(f);
      }
    }
    if(b.captured||b.reads.length!==1)continue;
    if(declaration.kind==="function-decl"&&declaration.local&&
      functionOccurrences.get(declaration)===1)exported.add(declaration);
    else if(declaration.kind==="local"&&declaration.names.length===1&&declaration.values.length===1){
      const init=ungroup(declaration.values[0]!);
      if(init.kind==="function-expr"&&functionOccurrences.get(init)===1)exported.add(init);
    }
  }
  const runtimeReceiver = (binding: LexicalBinding): boolean => {
    const decl = binding.declaration;
    return binding.writes.length !== 0 || decl.kind === "generic-for" || decl.kind === "numeric-for" ||
      ((decl.kind === "function-expr" || decl.kind === "function-decl") && binding.scope === decl.body &&
        (decl.isVararg || usesFunctionEnvironment || exported.has(decl) ||
          (decl.kind === "function-decl" && decl.name.includes(":"))));
  };
  // ValueTracking marks an assigned global Written for the whole chunk.
  // getBuiltin and canImport then reject that global, including library
  // fields. A bare require also has a separate compiler inlining check.
  const writtenGlobal = (id: Extract<Expression, {kind: "identifier"}>): boolean =>
    !references.has(id) && globalWrites.has(id.name);

  const runtimeTarget = (expression: Expression, seen: Set<LexicalBinding>): boolean => {
    expression = ungroup(expression);
    if (expression.kind === "call" || expression.kind === "method-call" || expression.kind === "index") return true;
    if (expression.kind === "identifier") {
      if (expression.name !== "require" && writtenGlobal(expression)) return true;
      const binding = references.get(expression);
      if (!binding || seen.has(binding) || seen.size >= 64) return false;
      // A loop variable is supplied by the iterator. A parameter used as the
      // callee keeps its own boundary, even in a variadic wrapper.
      if (binding.writes.length || binding.declaration.kind === "generic-for" || binding.declaration.kind === "numeric-for") return true;
      const value = initializer(binding);
      return value !== undefined && runtimeTarget(value, new Set(seen).add(binding));
    }
    if (expression.kind !== "property") return false;
    const object = ungroup(expression.object);
    if (object.kind === "call" || object.kind === "method-call" || object.kind === "index" || object.kind === "property") return true;
    if (object.kind !== "identifier") return false;
    if (writtenGlobal(object)) return true;
    const binding = references.get(object);
    if (!binding || seen.has(binding) || seen.size >= 64) return false;
    if (runtimeReceiver(binding)) return true;
    const value = initializer(binding);
    if (!value) return false;
    const initialized = ungroup(value);
    // getBuiltin only recognizes an object local initialized directly with a
    // global (or `global or fallback`). For a table literal the grouped
    // check above has already ruled out resolving an inlineable field.
    if (initialized.kind === "identifier") return references.get(initialized) != null;
    return initialized.kind === "table" || initialized.kind === "if-expr" || initialized.kind === "call" || initialized.kind === "method-call" ||
      initialized.kind === "index" || initialized.kind === "property";
  };
  for (const call of grouped) {
    if (runtimeTarget(call.callee, new Set())) direct.add(call);
  }
  // Luau::compileExprCall uses compileExprTempMultRet on the final argument
  // of an ordinary call, but a fastcall or inlineable parent can instead
  // request a fixed result. A method uses NAMECALL; a protected parent
  // is either printed with a fence or separately proved not to be an
  // inlinable literal or builtin. Unshadowed print/warn are ordinary Luau
  // calls (neither pinned compiler has a builtin optimization for them).
  for (const {parent, child} of argumentTails) {
    const callee = ungroup(parent.callee);
    const ordinaryGlobal = callee.kind === "identifier" && !references.has(callee) &&
      globals.has(callee.name) && (callee.name === "print" || callee.name === "warn");
    if ((parent.preserveBoundary && !parent.inlineForIdentity) || ordinaryGlobal) markOpen(child);
  }
  // The compiler cannot inline a call whose consumer needs the open result
  // packet. Prove the literal can't be narrowed to one result; never turn a
  // grouped call, fixed assignment or earlier list entry into an open one.
  for (const call of calls) {
    if (openResultPositions.has(call) && occurrences.get(call) === 1 &&
        ungroup(call.callee).kind === "identifier" && localLiteralPacket(call.callee, new Set())) direct.add(call);
  }
  return {grouped, direct};
}

export function groupedCallBoundaries(body: Block): ReadonlySet<CallExpression> {
  return analyzeCallBoundaries(body).grouped;
}
