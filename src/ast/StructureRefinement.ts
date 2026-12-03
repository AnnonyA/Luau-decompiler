import { analyzeBindings } from "../analysis/Bindings.js";
import type { Block, Chunk, Expression, Statement } from "./Ast.js";
import { countIdentifier, endsInExit, mapChildExpressions, mapStatementExpressions, rewriteBlocks, rewriteExpression } from "./AstWalk.js";

export interface StructureOptions {
  ifExpressions: boolean;
  /** Rewrite `else` after an exit into guard clauses. */
  guards: boolean;
}

type IfStatement = Extract<Statement, { kind: "if" }>;

/** Where control goes when a block runs off its end: the end of the function
 * (a bare `return` there is redundant) or the next iteration of a loop (a
 * `continue` there is redundant). */
type Tail = "function" | "loop" | undefined;

interface Context {
  tail: Tail;
  /** The block is the whole function or loop body, not a branch of it. */
  root: boolean;
  /** A repeat body: its locals stay visible to the `until` condition. */
  until?: Expression;
}

/**
 * Structural rewrites that keep every evaluation and its order.
 *
 * The compiler emits the same code for `if c then return end; rest` and
 * `if not c then rest end` at a tail, for `a and b` in a test and two nested
 * tests, and for a branch body shared by several conditions. These rewrites
 * choose the spelling a person would have written: guard clauses instead of
 * `else` after an exit, one condition instead of repeated identical arms,
 * and positive conditions instead of negated guards.
 */
export function refineStructure(ast: Chunk, options: StructureOptions): Chunk {
  const {captured, stableInputs, privateLocals, globals} = structuralBindings(ast);
  const refiner = new Refiner(options, captured, stableInputs, privateLocals, globals);
  return { ...ast, body: refiner.block(ast.body, { tail: "function", root: true }) };
}

/** Late temporary folding can expose the terminal shape after the ordinary
 * structural pass. Revisit only this value proof, without changing guards. */
export function recoverPrivateLogicalReturns(ast: Chunk): Chunk {
  const {captured, stableInputs, privateLocals, globals} = structuralBindings(ast);
  const refiner = new Refiner({ifExpressions: true, guards: false}, captured, stableInputs, privateLocals, globals);
  return {...ast, body: rewriteBlocks(ast.body, body => {
    const statements = refiner.recoverGuardedInitializers(refiner.recoverLogicalReturn(body.statements));
    return statements === body.statements ? body : {...body, statements};
  })};
}

/** A dead private cell can represent one returned boolean decision tree.
 * Admit only terminal reads, exact owning writes, exhaustive leaves and boolean
 * payloads; no call-produced value, closure or early exit is moved. */
export function recoverPrivateBooleanSelections(ast:Chunk):Chunk {
  const owners=new Map<Statement,ReturnType<typeof analyzeBindings>["bindings"][number]>();
  for(const slot of analyzeBindings(ast.body).bindings){
    if(slot.declaration.kind==="local"&&!slot.captured&&slot.reads.length>0&&slot.reads.length<=9&&slot.writes.length>=2)
      owners.set(slot.declaration,slot);
  }
  if(!owners.size)return ast;
  const known=(x:Expression,depth=0):boolean=>{
    if(depth>9)return false;
    if(x.kind==="if-expr")return known(x.consequent,depth+1)&&known(x.alternate,depth+1)&&x.branches.every(q=>known(q.value,depth+1));
    if(x.kind==="paren")return known(x.expression,depth+1);
    if(x.kind==="binary"&&(x.op==="and"||x.op==="or"))return known(x.left,depth+1)&&known(x.right,depth+1);
    return booleanResult(x);
  };
  const body=rewriteBlocks(ast.body,b=>{
    const [decl,select,ret]=b.statements.slice(-3);
    if(decl?.kind!=="local"||decl.names.length!==1||decl.values.length||decl.definition?.debugName||
       decl.debugDeclaration||decl.types?.some(Boolean)||select?.kind!=="if"||
       !select.alternate||select.branches.length||ret?.kind!=="return"||ret.values.length!==1)return b;
    const binding=owners.get(decl);
    if(!binding)return b;
    const reads=new Set(binding.reads.map(r=>r.node));
    if(ret.values[0]?.kind!=="identifier"||!reads.delete(ret.values[0]))return b;
    const writes=new Set(binding.writes.map(w=>w.node));
    let budget=28;
    function evaluate(nodes:readonly Statement[],incoming?:Expression):Expression|undefined{
      if(--budget<0||nodes.length>2)return undefined;
      let value=incoming;
      for(const s of nodes){
        if(s.kind==="assign"&&s.targets.length===1&&s.targets[0]?.kind==="identifier"&&writes.delete(s.targets[0])&&
           s.values.length===1&&known(s.values[0]!)&&!containsFunction(s.values[0]!)){
          // A fallthrough may only carry a literal, not a deferred lookup
          // or call that originally ran before the following condition.
          if(s!==nodes.at(-1)&&s.values[0]!.kind!=="literal"&&nodes.at(-1)?.kind!=="return")return undefined;
          value=s.values[0];
        }else if(s.kind==="return"&&s===nodes.at(-1)&&s.values.length===1&&s.values[0]?.kind==="identifier"&&reads.delete(s.values[0])&&value){
          return value;
        }else if(s.kind==="if"&&!s.branches.length&&s===nodes.at(-1)&&
                 !containsFunction(s.test)&&(value===undefined||value.kind==="literal")){
          const yes=evaluate(s.consequent.statements,value);
          const no=s.alternate?evaluate(s.alternate.statements,value):value;
          if(!yes||!no)return undefined;
          if(known(s.test)&&no.kind==="literal"&&typeof no.value==="boolean"){
            value=no.value?disjunction(negateTest(s.test),yes):conjunction(s.test,yes);
          }else{
            value=simplifyExpression({kind:"if-expr",test:s.test,consequent:yes,branches:[],alternate:no});
          }
        }else return undefined;
      }
      return value;
    }
    const value=evaluate([select]);
    if(!value||writes.size||reads.size)return b;
    return {...b,statements:[...b.statements.slice(0,-3),{...ret,values:[value]}]};
  });
  return body===ast.body?ast:{...ast,body};
}

function structuralBindings(ast: Chunk) {
  const captured = new Set<string>();
  const stableInputs = new Set<Expression>();
  const privateLocals = new Set<Statement>();
  const {bindings, globals} = analyzeBindings(ast.body);
  for (const binding of bindings) {
    if (binding.captured) captured.add(binding.name);
    if (!binding.captured && binding.declaration.kind === "local") privateLocals.add(binding.declaration);
    // In the pinned compilers a parameter has no owner block, so statement
    // register reuse cannot release its backing reference in either form.
    // Ordinary locals can be released at preceding statement boundaries and
    // are deliberately not accepted. See private-logical-returns.md.
    const parameter = (binding.declaration.kind === "function-decl" || binding.declaration.kind === "function-expr") &&
      binding.declarationIndex !== undefined;
    if (parameter && !binding.captured && binding.writes.length === 0) {
      for (const read of binding.reads) stableInputs.add(read.node);
    }
  }
  return {captured, stableInputs, privateLocals, globals};
}

class Refiner {
  constructor(private readonly options: StructureOptions, private readonly captured: ReadonlySet<string>,
    private readonly stableInputs: ReadonlySet<Expression>, private readonly privateLocals: ReadonlySet<Statement>,
    private readonly globals: ReadonlySet<string>) {}

  block(body: Block, context: Context): Block {
    const count = body.statements.length;
    let statements = body.statements.map((statement, index) =>
      this.statement(statement, index === count - 1 ? context.tail : undefined));
    statements = mergeTerminalGuards(statements);
    statements = statements.map((statement) => (statement.kind === "if" ? mergeEqualArms(statement) : statement));
    statements = this.recoverValues(statements);
    if (this.options.ifExpressions) statements = this.recoverLogicalReturn(statements);
    statements = dropTailExit(statements, context);
    if (this.options.guards) statements = flattenExits(statements, context);
    if (this.options.guards) statements = preferSmallReturnGuard(statements, context);
    if (this.options.guards) statements = wrapNegatedGuards(statements, context);
    statements = rebuildLadders(statements, context);
    statements = returningLadders(mergeTerminalGuards(statements));
    if (this.options.ifExpressions) statements = this.shortCircuitReturns(statements);
    const unchanged = statements.length === count && statements.every((statement, index) => statement === body.statements[index]);
    return unchanged ? body : { ...body, statements };
  }

  private statement(statement: Statement, tail: Tail): Statement {
    const mapped = mapStatementExpressions(statement, (expression) => this.expression(expression));
    // Shared arms are compared as emitted, before any of them loses a
    // redundant trailing return.
    const withExpressions = mapped.kind === "if" ? mergeEqualArms(mapped) : mapped;
    switch (withExpressions.kind) {
      case "function-decl":
        return this.withBody(withExpressions, this.block(withExpressions.body, { tail: "function", root: true }));
      case "while": {
        const refined = this.withBody(withExpressions, this.block(withExpressions.body, { tail: "loop", root: true }));
        return recoverLoopCondition(refined);
      }
      case "numeric-for":
      case "generic-for":
        return this.withBody(withExpressions, this.block(withExpressions.body, { tail: "loop", root: true }));
      case "repeat": {
        const refined = this.withBody(withExpressions,
          this.block(withExpressions.body, { tail: "loop", root: true, until: withExpressions.test }));
        // A trailing `if c then break end` runs right before the test: `until c or test`.
        // A `continue` jumps straight to the test and would start evaluating `c`.
        let { body, test } = refined;
        while (!continues(body)) {
          const last = body.statements.at(-1);
          if (!isGuard(last) || last.consequent.statements.length !== 1 || last.consequent.statements[0]!.kind !== "break") break;
          body = { ...body, statements: body.statements.slice(0, -1) };
          test = disjunction(last.test, test);
        }
        return body === refined.body ? refined : { ...refined, body, test };
      }
      case "do":
        return this.withBody(withExpressions, this.block(withExpressions.body, { tail, root: false }));
      case "if": {
        // Jumps to a final `return` are compiled as `return`, so an arm's bare
        // return may or may not have been written. A short arm beside a long
        // one, or beside one that returns a value, was a guard clause: keep
        // its return and let the other arm follow it.
        const kept = tail === "function" ? guardArm(withExpressions) : undefined;
        const arm = (body: Block): Block => this.block(body, { tail: body === kept ? undefined : tail, root: false });
        const consequent = arm(withExpressions.consequent);
        const branches = withExpressions.branches.map((branch) => {
          const next = arm(branch.body);
          return next === branch.body ? branch : { ...branch, body: next };
        });
        const alternate = withExpressions.alternate ? arm(withExpressions.alternate) : undefined;
        const unchanged = consequent === withExpressions.consequent && alternate === withExpressions.alternate &&
          branches.every((branch, index) => branch === withExpressions.branches[index]);
        return unchanged ? withExpressions : { ...withExpressions, consequent, branches, alternate };
      }
      default:
        return withExpressions;
    }
  }

  private withBody<T extends Statement & { body: Block }>(statement: T, body: Block): T {
    return body === statement.body ? statement : { ...statement, body };
  }

  private expression(expression: Expression): Expression {
    const mapped = mapChildExpressions(expression, (child) => this.expression(child));
    if (mapped.kind === "function-expr") {
      const body = this.block(mapped.body, { tail: "function", root: true });
      return body === mapped.body ? mapped : { ...mapped, body };
    }
    const value = simplifyExpression(mapped);
    if (value.kind !== "if-expr" || value.branches.length !== 0) return value;

    return value.nativeExplicitChoice ? value : this.shortCircuitValue(value.test, value.consequent, value.alternate) ?? value;
  }

  private shortCircuitValue(test: Expression, yes: Expression, no: Expression): Expression | undefined {
    if (test.kind === "unary" && test.op === "not") {
      test = test.argument;
      [yes, no] = [no, yes];
    }
    // Two adjacent reads of the same lexical cell have no intervening effect.
    // A repeated global lookup, on the other hand, can invoke __index twice.
    if (test.kind !== "identifier" || this.globals.has(test.name)) return undefined;
    if (yes.kind === "identifier" && yes.name === test.name && !containsFunction(no)) return disjunction(test, no);
    if (no.kind === "identifier" && no.name === test.name && !containsFunction(yes)) return conjunction(test, yes);
    return undefined;
  }

  private shortCircuitReturns(statements: Statement[]): Statement[] {
    const tail = statements.at(-1);
    const guard = statements.at(-2);
    if (tail?.kind !== "return" || tail.values.length !== 1 || !isGuard(guard) ||
        guard.consequent.statements.length !== 1) return statements;
    const arm = guard.consequent.statements[0]!;
    if (arm.kind !== "return" || arm.values.length !== 1) return statements;
    const yes = arm.values[0]!, no = tail.values[0]!;
    // An ungrouped return call or vararg can supply zero or many values.
    const open = (v: Expression) => v.kind === "call" || v.kind === "method-call" || v.kind === "vararg";
    if (open(yes) || open(no)) return statements;
    let value = this.shortCircuitValue(guard.test, yes, no);
    // Optimized code can place the common return after the guard. Recover a
    // positive scalar choice when it eliminates negations from a compound test.
    if (!value && guard.test.kind === "binary" && (guard.test.op === "and" || guard.test.op === "or") &&
        guard.test.left.kind === "unary" && guard.test.left.op === "not" &&
        guard.test.right.kind === "unary" && guard.test.right.op === "not" &&
        (yes.kind === "identifier" || yes.kind === "literal") && (no.kind === "identifier" || no.kind === "literal")) {
      value = {kind: "if-expr", test: negateTest(guard.test), consequent: no, branches: [], alternate: yes};
    }
    return value ? [...statements.slice(0, -2), {...tail, values: [value]}] : statements;
  }

  /** Assignments split across a test are one short-circuit or conditional value. */
  private recoverValues(statements: Statement[]): Statement[] {
    const out: Statement[] = [];
    for (const statement of statements) {
      const next = this.options.ifExpressions ? conditionalAssignment(statement) : statement;
      const previous = out.at(-1);
      const merged = previous ? this.mergeWithPrevious(previous, next) : undefined;
      if (merged) {
        out[out.length - 1] = merged;
      } else {
        out.push(next);
      }
    }
    return out;
  }

  private mergeWithPrevious(previous: Statement, statement: Statement): Statement | undefined {
    // A fresh private cell initialized to an inert literal, then overwritten
    // in exactly one branch, is a scalar select. The initializer contributes
    // no effects or retained object, and neither expression may observe the
    // cell before its initialization. Captured cells keep their writes: they
    // can be observed during the test and affect native closure freshness.
    if (this.options.ifExpressions && previous.kind === "local" && previous.names.length === 1 &&
        previous.values.length === 1 && previous.values[0]!.kind === "literal" && isGuard(statement) &&
        statement.consequent.statements.length === 1) {
      const name = previous.names[0]!;
      const store = statement.consequent.statements[0]!;
      const assigned = store.kind === "assign" ? singleStore(store) : undefined;
      if (assigned?.name === name && !this.captured.has(name) &&
          countIdentifier(statement.test, name) === 0 && countIdentifier(assigned.value, name) === 0 &&
          !containsFunction(statement.test) && !containsFunction(assigned.value) && !isPack(assigned.value)) {
        const value: Expression = {kind: "if-expr", test: statement.test, consequent: assigned.value,
          branches: [], alternate: previous.values[0]!};
        return withStoredValue(previous, simplifyExpression(value));
      }
    }
    // `x = a; if x then x = b end`  is  `x = a and b`  (and `or` for `if not x`).
    const guarded = guardedReassignment(statement);
    if (guarded) {
      const assigned = singleStore(previous);
      if (assigned && assigned.name === guarded.name && assigned.value.kind !== "function-expr" &&
          countIdentifier(guarded.value, guarded.name) === 0 && !isPack(assigned.value) &&
          (previous.kind === "local" || !this.captured.has(guarded.name))) {
        const value: Expression = { kind: "binary", op: guarded.op, left: assigned.value, right: guarded.value };
        return withStoredValue(previous, simplifyExpression(value));
      }
    }
    // `local x` directly followed by its first assignment is one declaration.
    if (previous.kind === "local" && previous.names.length === 1 && previous.values.length === 0) {
      const assigned = singleStore(statement);
      const name = previous.names[0]!;
      if (assigned && statement.kind === "assign" && assigned.name === name && !this.captured.has(name) &&
          assigned.value.kind !== "function-expr" && countIdentifier(assigned.value, name) === 0) {
        return { ...previous, values: [assigned.value], types: undefined };
      }
    }
    return undefined;
  }

  recoverGuardedInitializers(statements: Statement[]): Statement[] {
    let out = statements;
    for (let index = 0; index < statements.length;) {
      const previous = statements[index]!, statement = statements[index + 1];
      // A private boolean initializer can absorb the compiler's two-stage
      // selection, but do not inline it into its downstream call: callee lookup
      // (including a global __index hook) must still occur after both predicates.
      if (previous.kind === "local" && previous.names.length === 1 &&
          previous.values.length === 1 && previous.values[0]!.kind === "literal" &&
          typeof previous.values[0]!.value === "boolean" && isGuard(statement) &&
          statement.consequent.statements.length === 2 && this.privateLocals.has(previous)) {
        const name = previous.names[0]!;
        const [reset, inner] = statement.consequent.statements;
        const resetValue = reset?.kind === "assign" ? singleStore(reset) : undefined;
        if (resetValue?.name === name && resetValue.value.kind === "literal" && resetValue.value.value === false &&
            isGuard(inner) && inner.consequent.statements.length === 1) {
          const final = inner.consequent.statements[0];
          const assigned = final?.kind === "assign" ? singleStore(final) : undefined;
          const safe = (expr: Expression) => !containsFunction(expr) && countIdentifier(expr, name) === 0;
          if (assigned?.name === name && booleanResult(statement.test) && booleanResult(inner.test) &&
              safe(statement.test) && safe(inner.test) && safe(assigned.value)) {
            const tail: Expression = isPack(assigned.value) ? {kind:"paren",expression:assigned.value} : assigned.value;
            const innerValue = conjunction(inner.test,tail);
            const value = previous.values[0]!.value ? disjunction(negateTest(statement.test),innerValue)
              : conjunction(statement.test,innerValue);
            if (out === statements) out = statements.slice(0,index);
            out.push(withStoredValue(previous,value));
            index += 2;
            continue;
          }
        }
      }
      if (out !== statements) out.push(previous);
      index++;
    }
    return out;
  }

  /** A private result cell used only by terminal truthiness guards can be the
   * value of `and`/`or`. Each intermediate input must remain rooted by another
   * unchanged parameter, or have a proved primitive result; private alone is insufficient
   * because dropping the last table reference early can be observed by GC. */
  recoverLogicalReturn(statements: Statement[]): Statement[] {
    for (let index = statements.length - 3; index >= 0; index--) {
      const declaration = statements[index]!;
      if (declaration.kind !== "local" || declaration.names.length !== 1 || declaration.values.length !== 1) continue;
      const name = declaration.names[0]!;
      const stable = (value: Expression): boolean => primitiveValue(value) ||
        (value.kind === "identifier" && this.stableInputs.has(value)) ||
        (value.kind === "paren" && stable(value.expression));
      if (!this.privateLocals.has(declaration) || !stable(declaration.values[0]!) ||
          containsFunction(declaration.values[0]!)) continue;
      let budget = 48;
      const safe = (value: Expression): boolean => countIdentifier(value, name) === 0 && !containsFunction(value);
      const returnsCell = (statement: Statement | undefined): boolean => statement?.kind === "return" &&
        statement.values.length === 1 && statement.values[0]!.kind === "identifier" && statement.values[0]!.name === name;
      const scalar = (value: Expression): Expression => value.kind === "call" || value.kind === "method-call" || value.kind === "vararg"
        ? {kind: "paren", expression: value} : value;
      const cellTest = (statement: Statement | undefined): {guard: IfStatement; inverted: boolean} | undefined => {
        if (!isGuard(statement)) return undefined;
        let test = statement.test;
        while (test.kind === "paren") test = test.expression;
        const inverted = test.kind === "unary" && test.op === "not";
        if (inverted) test = (test as Extract<Expression, {kind: "unary"}>).argument;
        while (test.kind === "paren") test = test.expression;
        return test.kind === "identifier" && test.name === name ? {guard: statement, inverted} : undefined;
      };
      const logical = (body: Statement[], input: Expression): Expression | undefined => {
        if (--budget < 0 || body.length < 2) return undefined;
        const tested = cellTest(body[0]);
        if (!tested) return undefined;
        // Flattened early returns represent the other spelling of the same
        // short-circuit chain: `if result then return result end; rest`.
        if (tested.guard.consequent.statements.length === 1 && returnsCell(tested.guard.consequent.statements[0])) {
          const right = closed(body.slice(1));
          return right && simplifyExpression({kind: "binary", op: tested.inverted ? "and" : "or", left: input, right});
        }
        if (body.length !== 2 || !returnsCell(body[1])) return undefined;
        const right = closed(tested.guard.consequent.statements);
        return right && simplifyExpression({kind: "binary", op: tested.inverted ? "or" : "and", left: input, right});
      };
      const closed = (body: Statement[]): Expression | undefined => {
        if (--budget < 0) return undefined;
        const first = body[0];
        if (body.length === 1 && first?.kind === "return" && first.values.length === 1) {
          const value = first.values[0]!;
          // An existing return call or vararg is an open pack, not one value.
          if (value.kind !== "call" && value.kind !== "method-call" && value.kind !== "vararg" && safe(value)) return value;
        }
        const assignment = first?.kind === "assign" ? singleStore(first) : undefined;
        if (assignment?.name === name && safe(assignment.value)) {
          if (body.length === 2 && returnsCell(body[1])) return scalar(assignment.value);
          if (stable(assignment.value)) return logical(body.slice(1), assignment.value);
        }
        if (first?.kind === "if" && first.branches.length === 0 && safe(first.test)) {
          const remaining = first.alternate ? (body.length === 1 ? first.alternate.statements : undefined) : body.slice(1);
          if (remaining) {
            const consequent = closed(first.consequent.statements);
            const alternate = closed(remaining);
            if (consequent && alternate) return simplifyExpression({kind: "if-expr", test: first.test,
              consequent, branches: [], alternate});
          }
        }
        return undefined;
      };
      // Independent boolean guard tests may reset a private cell to false
      // before entering a nested test. Splice only exact false fallbacks:
      // an arbitrary truthiness test could produce nil instead of false.
      const isFalse = (expr: Expression): boolean => expr.kind === "literal" && expr.value === false;
      let falseBudget = 16;
      const falseArm = (body: readonly Statement[]): Expression | undefined => {
        if (--falseBudget < 0 || !body.length) return undefined;
        const first = body[0]!;
        const assigned = first.kind === "assign" ? singleStore(first) : undefined;
        if (assigned?.name === name && safe(assigned.value)) {
          if (body.length === 1) return scalar(assigned.value);
          return isFalse(assigned.value) ? falseArm(body.slice(1)) : undefined;
        }
        if (body.length !== 1 || !isGuard(first) || !safe(first.test) || !booleanResult(first.test)) return undefined;
        const right = falseArm(first.consequent.statements);
        return right && conjunction(first.test, right);
      };
      if (isFalse(declaration.values[0]!) && returnsCell(statements.at(-1)) &&
          isGuard(statements[index + 1])) {
        const value = falseArm(statements.slice(index + 1, -1));
        if (value) return [...statements.slice(0, index), {kind: "return", values: [value]}];
      }
      // Some compiler layouts return a staged boolean on each independent
      // guard, then assign the final value. The staged cell holds primitives
      // only, and each predicate still runs once in the same short-circuit
      // order; the tail retains assignment's single-result adjustment.
      const start = declaration.values[0]!;
      if (start.kind === "literal" && typeof start.value === "boolean" && returnsCell(statements.at(-1))) {
        const guards: Array<{test: Expression; value: boolean}> = [];
        let staged = start.value, at = index + 1;
        for (; at + 1 < statements.length - 1 && guards.length < 8; at += 2) {
          const guard = statements[at], next = statements[at + 1];
          const store = next?.kind === "assign" ? singleStore(next) : undefined;
          if (!isGuard(guard) || guard.consequent.statements.length !== 1 ||
              !returnsCell(guard.consequent.statements[0]) || !safe(guard.test) ||
              (staged && !booleanResult(guard.test)) || store?.name !== name || !safe(store.value)) break;
          guards.push({test: guard.test, value: staged});
          if (at + 1 === statements.length - 2 && guards.length >= 2) {
            const result = guards.reduceRight((tail, guard) => guard.value
              ? disjunction(guard.test, tail)
              : conjunction(simplifyExpression({kind: "unary", op: "not", argument: guard.test}), tail), scalar(store.value));
            return [...statements.slice(0, index), {kind: "return", values: [result]}];
          }
          if (store.value.kind !== "literal" || typeof store.value.value !== "boolean") break;
          staged = store.value.value;
        }
      }
      const value = logical(statements.slice(index + 1), declaration.values[0]!);
      if (value) return [...statements.slice(0, index), {kind: "return", values: [value]}];
      // A complex remaining tail need not prevent joining a proved primitive
      // prefix. Keep the final guard and the cell, so the rest still observes
      // exactly the same writes and early exit. Intermediate object references
      // and mutable/captured cells never qualify as the left-hand input.
      let input = declaration.values[0]!;
      let end = index + 1;
      for (;;) {
        const first = cellTest(statements[end]);
        const next = cellTest(statements[end + 2]);
        const store = statements[end + 1];
        const assigned = store?.kind === "assign" ? singleStore(store) : undefined;
        if (!stable(input) || !first || !next || first.inverted !== next.inverted ||
            first.guard.consequent.statements.length !== 1 || !returnsCell(first.guard.consequent.statements[0]) ||
            next.guard.consequent.statements.length !== 1 || !returnsCell(next.guard.consequent.statements[0]) ||
            assigned?.name !== name || !safe(assigned.value)) break;
        input = simplifyExpression({kind: "binary", op: first.inverted ? "and" : "or", left: input, right: scalar(assigned.value)});
        end += 2;
      }
      if (end > index + 1) {
        statements = [...statements.slice(0, index), {...declaration, values: [input], types: undefined}, ...statements.slice(end)];
      }
    }
    return statements;
  }
}

// ---------------------------------------------------------------- expressions

function simplifyExpression(expression: Expression): Expression {
  if (expression.kind === "unary" && expression.op === "not") {
    let argument = expression.argument;
    while (argument.kind === "paren") argument = argument.expression;
    // Equality and inequality are exact boolean complements, including for
    // NaN and __eq. Relational comparisons deliberately keep their negation.
    if (argument.kind === "binary" && (argument.op === "==" || argument.op === "~=")) {
      return { ...argument, op: argument.op === "==" ? "~=" : "==" };
    }
  }
  if (expression.kind === "binary" && (expression.op === "and" || expression.op === "or")) {
    // `and`/`or` are associative in both value and evaluation order.
    const right = expression.right;
    if (right.kind === "binary" && right.op === expression.op) {
      return simplifyExpression({
        ...expression,
        left: simplifyExpression({ ...expression, left: expression.left, right: right.left }),
        right: right.right,
      });
    }
  }
  if (expression.kind === "if-expr" && expression.branches.length === 0) {
    // `if c then (a or b) else b` selects exactly what `c and a or b` selects.
    const { consequent, alternate } = expression;
    // A shared result in two branches of a scalar select needs one spelling.
    // Only coalesce leaves: separate closures, allocations and call sites
    // can carry different identities even when their source looks identical.
    const nestedYes = consequent.kind === "if-expr" && consequent.branches.length === 0;
    const nested = nestedYes ? consequent : alternate;
    const shared = nestedYes ? alternate : consequent;
    if (nested.kind === "if-expr" && nested.branches.length === 0 &&
        (shared.kind === "identifier" || shared.kind === "literal")) {
      const matchesYes = sameNode(nested.consequent, shared);
      const matchesNo = sameNode(nested.alternate, shared);
      if (matchesYes !== matchesNo) {
        const usePositiveTest = nestedYes ? matchesNo : matchesYes;
        const innerTest = usePositiveTest ? nested.test : negateTest(nested.test);
        let test = nestedYes ? conjunction(expression.test, innerTest) : disjunction(expression.test, innerTest);
        const distinct = matchesYes ? nested.alternate : nested.consequent;
        let yes = nestedYes ? distinct : shared;
        let no = nestedYes ? shared : distinct;
        const opposite = negateTest(test);
        if (negationCost(opposite) < negationCost(test)) {
          test = opposite;
          [yes, no] = [no, yes];
        }
        return simplifyExpression({...expression, test, consequent: yes, alternate: no});
      }
    }
    if (consequent.kind === "literal" && alternate.kind === "literal" &&
        typeof consequent.value === "boolean" && typeof alternate.value === "boolean" &&
        consequent.value !== alternate.value) {
      const asBoolean = (value: Expression): Expression => {
        if ((value.kind === "literal" && typeof value.value === "boolean") ||
            (value.kind === "unary" && value.op === "not") ||
            (value.kind === "binary" && ["==", "~=", "<", "<=", ">", ">="].includes(value.op))) return value;
        return {kind: "unary", op: "not", argument: {kind: "unary", op: "not", argument: value}};
      };
      // Keep boolean coercion for arbitrary values, evaluate the test once,
      // and never invert an ordering comparison (which would change NaNs).
      if (consequent.value) return asBoolean(expression.test);
      if (expression.test.kind === "unary" && expression.test.op === "not")
        return asBoolean(expression.test.argument);
      return simplifyExpression({kind: "unary", op: "not", argument: expression.test});
    }
    // A boolean select may be the value form of a short-circuit condition.
    // The selected arm is still evaluated once and adjusted to one result.
    // `test and value` may return nil (or a truthy non-boolean), so keep the
    // original select unless the reused test is proved to produce a boolean.
    // Keep arbitrary truthiness selects in their explicit form; there is no
    // evidence that their original value was a boolean logical expression.
    // Function literals retain their original compiler naming/creation form.
    if (!containsFunction(expression)) {
      const bool = (value: Expression, expected: boolean): boolean =>
        value.kind === "literal" && value.value === expected;
      if (bool(alternate, false) && booleanValue(expression.test)) {
        return conjunction(expression.test, consequent);
      }
      if (bool(consequent, true) && booleanValue(expression.test)) {
        return disjunction(expression.test, alternate);
      }
      if (bool(consequent, false) && booleanValue(expression.test)) {
        return conjunction(simplifyExpression({kind: "unary", op: "not", argument: expression.test}), alternate);
      }
      if (bool(alternate, true) && booleanValue(expression.test)) {
        return disjunction(simplifyExpression({kind: "unary", op: "not", argument: expression.test}), consequent);
      }
    }
    if (isInertLiteral(alternate) && consequent.kind === "binary" && consequent.op === "or" &&
        sameNode(consequent.right, alternate)) {
      return {
        kind: "binary", op: "or",
        left: { kind: "binary", op: "and", left: expression.test, right: consequent.left },
        right: alternate,
      };
    }
  }
  return expression;
}

/** Value-level proof; truthiness alone cannot justify replacing a false/true
 * arm by the original value of an identifier, property, or call. */
function booleanValue(expression: Expression, depth = 0): boolean {
  if (depth >= 32) return false;
  if (expression.kind === "literal") return typeof expression.value === "boolean";
  if (expression.kind === "paren") return booleanValue(expression.expression, depth + 1);
  if (expression.kind === "unary") return expression.op === "not";
  if (expression.kind === "binary") {
    if (["==", "~=", "<", "<=", ">", ">="].includes(expression.op)) return true;
    if (expression.op === "and" || expression.op === "or")
      return booleanValue(expression.left, depth + 1) && booleanValue(expression.right, depth + 1);
  }
  return false;
}

/** Intermediate logical cells may be dropped only when they cannot retain an
 * object. Comparisons and `not` return booleans even when operands invoke a
 * metamethod. For `left and primitive`, a skipped right side returns only nil
 * or false; a selected right side has the proved primitive result. */
function booleanResult(expr: Expression, depth = 0): boolean {
  if (depth > 32) return false;
  if (expr.kind === "paren") return booleanResult(expr.expression, depth + 1);
  if (expr.kind === "literal") return typeof expr.value === "boolean";
  if (expr.kind === "unary") return expr.op === "not";
  return expr.kind === "binary" && (["==", "~=", "<", "<=", ">", ">="].includes(expr.op) ||
    ((expr.op === "and" || expr.op === "or") && booleanResult(expr.left, depth + 1) && booleanResult(expr.right, depth + 1)));
}

function primitiveValue(expression: Expression, depth = 0): boolean {
  if (depth >= 32) return false;
  if (expression.kind === "literal" || booleanValue(expression, depth)) return true;
  if (expression.kind === "paren") return primitiveValue(expression.expression, depth + 1);
  if (expression.kind === "binary" && expression.op === "and") return primitiveValue(expression.right, depth + 1);
  if (expression.kind === "binary" && expression.op === "or")
    return primitiveValue(expression.left, depth + 1) && primitiveValue(expression.right, depth + 1);
  if (expression.kind === "if-expr") return primitiveValue(expression.consequent, depth + 1) &&
    primitiveValue(expression.alternate, depth + 1) && expression.branches.every(branch => primitiveValue(branch.value, depth + 1));
  return false;
}

function isInertLiteral(expression: Expression): boolean {
  return expression.kind === "literal";
}

function isPack(expression: Expression): boolean {
  return expression.kind === "vararg";
}

/** Negate a test. Only truthiness is observed, so `not not x` is `x` and
 * De Morgan applies; ordering comparisons keep an explicit `not` (NaN). */
/** A scalar fallback can be reached from both the outer false edge
 * and a false/nil first choice. Keep the one native call at that shared
 * destination after both short-circuit decisions. */
export function recoverSharedScalarFallbacks(ast:Chunk):Chunk {
  const rewrite=(value:Expression):Expression=>{
    // A comparison reached by both guards is one original evaluation. Keep
    // the existing short-circuit order; do not merge independently authored
    // equality operations, which can call an observable metamethod.

    if(value.kind==="if-expr"&&!value.branches.length&&value.consequent.kind==="binary"&&value.consequent.op==="and"){
      const a=value.consequent.right,b=value.alternate;
      if(a.kind==="binary"&&b.kind==="binary"&&a.op==="=="&&b.op===a.op&&a.comparisonSite&&b.comparisonSite&&
         a.comparisonSite.ownerProtoId===b.comparisonSite.ownerProtoId&&a.comparisonSite.pc===b.comparisonSite.pc&&
         a.left.kind==="identifier"&&b.left.kind==="identifier"&&a.left.name===b.left.name&&
         a.right.kind==="identifier"&&b.right.kind==="identifier"&&a.right.name===b.right.name)
        return conjunction(disjunction(negateTest(value.test),value.consequent.left),b);
    }
    if(value.kind!=="if-expr"||value.branches.length||
      value.consequent.kind!=="binary"||value.consequent.op!=="or"||
      !matchesCommonScalarFallback(value.consequent.right,value.alternate))return value;
    return disjunction(conjunction(value.test,value.consequent.left),value.alternate);
  };
  const body=rewriteBlocks(ast.body,b=>{
    const statements=b.statements.map(s=>mapStatementExpressions(s,e=>rewriteExpression(e,rewrite)));
    return statements.every((s,i)=>s===b.statements[i])?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}

/** Exact same native call site and presentation on both reconstructed
 * edges. Do not merge two source calls with different boundaries merely
 * because their names, arguments, or running effects happen to match. */
function matchesCommonScalarFallback(a:Expression,b:Expression):boolean {
  if ((a.kind!=="call"&&a.kind!=="method-call")||a.kind!==b.kind||
      (b.kind!=="call"&&b.kind!=="method-call")||!a.evaluation||!b.evaluation||
      a.evaluation.ownerProtoId!==b.evaluation.ownerProtoId||a.evaluation.pc!==b.evaluation.pc||
      containsFunction(a)||containsFunction(b)) return false;
  const pairs:Array<[unknown,unknown]>=[[a,b]];
  let budget=512;
  while(pairs.length&&budget-->0){
    const [x,y]=pairs.pop()!;
    if(Object.is(x,y))continue;
    if(!x||!y||typeof x!=="object"||typeof y!=="object"||Array.isArray(x)!==Array.isArray(y))return false;
    const a=x as Record<string,unknown>,b=y as Record<string,unknown>;
    const keys=Object.keys(a);
    if(keys.length!==Object.keys(b).length||keys.some(key=>!Object.hasOwn(b,key)))return false;
    for(const key of keys)pairs.push([a[key],b[key]]);
  }
  return pairs.length===0;
}

export function negateTest(expression: Expression): Expression {
  if (expression.kind === "unary" && expression.op === "not") return expression.argument;
  if (expression.kind === "paren") return negateTest(expression.expression);
  if (expression.kind === "literal" && typeof expression.value === "boolean") return { ...expression, value: !expression.value };
  if (expression.kind === "binary") {
    if (expression.op === "==") return { ...expression, op: "~=" };
    if (expression.op === "~=") return { ...expression, op: "==" };
    if (expression.op === "and" || expression.op === "or") {
      return simplifyExpression({
        ...expression,
        op: expression.op === "and" ? "or" : "and",
        left: negateTest(expression.left),
        right: negateTest(expression.right),
      });
    }
  }
  return { kind: "unary", op: "not", argument: expression };
}

/** How awkward a test reads: a negated comparison needs parentheses. */
function negationCost(expression: Expression): number {
  let cost = 0;
  const visit = (node: Expression): void => {
    if (node.kind === "unary" && node.op === "not") {
      const argument = node.argument.kind === "paren" ? node.argument.expression : node.argument;
      cost += argument.kind === "binary" ? 2 : 1;
    }
    if (node.kind === "function-expr") return;
    mapChildExpressions(node, (child) => {
      visit(child);
      return child;
    });
  };
  visit(expression);
  return cost;
}

function conjunction(left: Expression, right: Expression): Expression {
  return simplifyExpression({ kind: "binary", op: "and", left, right });
}

function disjunction(left: Expression, right: Expression): Expression {
  return simplifyExpression({ kind: "binary", op: "or", left, right });
}


function sameNode(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null || typeof left !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as unknown[];
    return left.length === other.length && left.every((item, index) => sameNode(item, other[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  if (keys.length !== Object.keys(b).filter((key) => b[key] !== undefined).length) return false;
  return keys.every((key) => sameNode(a[key], b[key]));
}

// ------------------------------------------------------------------ if arms

/** Arms that run the same statements need only one copy of them. */
function mergeEqualArms(statement: IfStatement): IfStatement {
  let current = statement;
  for (;;) {
    // if a then (if b then P else X end) else X end   ->   if a and b then P else X end
    const inner = current.consequent.statements.length === 1 ? current.consequent.statements[0] : undefined;
    if (current.branches.length === 0 && inner?.kind === "if" && inner.branches.length === 0) {
      if (!current.alternate && !inner.alternate) {
        current = { ...current, test: conjunction(current.test, inner.test), consequent: inner.consequent };
        continue;
      }
      if (current.alternate && inner.alternate && sameNode(current.alternate, inner.alternate)) {
        current = { ...current, test: conjunction(current.test, inner.test), consequent: inner.consequent };
        continue;
      }
      if (current.alternate && inner.alternate && sameNode(current.alternate, inner.consequent)) {
        current = { ...current, test: conjunction(current.test, negateTest(inner.test)), consequent: inner.alternate };
        continue;
      }
    }
    // if a then X elseif b then X ...   ->   if a or b then X ...
    const arms = [{ test: current.test, body: current.consequent }, ...current.branches];
    const repeated = arms.findIndex((arm, index) => index + 1 < arms.length && sameNode(arm.body, arms[index + 1]!.body));
    if (repeated >= 0) {
      const merged = { test: disjunction(arms[repeated]!.test, arms[repeated + 1]!.test), body: arms[repeated]!.body };
      const next = [...arms.slice(0, repeated), merged, ...arms.slice(repeated + 2)];
      current = { ...current, test: next[0]!.test, consequent: next[0]!.body, branches: next.slice(1) };
      continue;
    }
    return current;
  }
}

function isGuard(statement: Statement | undefined): statement is IfStatement {
  return statement?.kind === "if" && statement.branches.length === 0 && !statement.alternate;
}

/** Adjacent guards with the same exit share the exit, while `or` preserves
 * exactly which predicates run. Never merge closure creation sites. */
function mergeTerminalGuards(statements: Statement[]): Statement[] {
  const terminal = (statement: Statement | undefined): statement is IfStatement => {
    if (!isGuard(statement) || statement.consequent.statements.length !== 1) return false;
    const exit = statement.consequent.statements[0]!;
    return exit.kind === "return" && !containsFunction(exit);
  };
  const terms = (test: Expression): number => test.kind === "binary" && test.op === "or"
    ? terms(test.left) + terms(test.right) : 1;
  const out: Statement[] = [];
  for (const statement of statements) {
    const previous = out.at(-1);
    if (terminal(previous) && terminal(statement) &&
        sameNode(previous.consequent, statement.consequent) && terms(previous.test) + terms(statement.test) <= 6) {
      out[out.length - 1] = {...previous, test: disjunction(previous.test, statement.test)};
    } else {
      out.push(statement);
    }
  }
  return out;
}

function containsFunction(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const node = value as Record<string, unknown>;
  return node.kind === "function-expr" || node.kind === "function-decl" || Object.values(node).some(containsFunction);
}

/** A run of three or more value-return guards is a dispatch ladder. Branch
 * bodies and their original return packs remain in their original scopes. */
function returningLadders(statements: Statement[]): Statement[] {
  const guard = (statement: Statement | undefined): statement is IfStatement => isGuard(statement) &&
    statement.consequent.statements.length === 1 && statement.consequent.statements[0]!.kind === "return" &&
    (statement.consequent.statements[0] as Extract<Statement, {kind: "return"}>).values.length > 0;
  const out: Statement[] = [];
  for (let index = 0; index < statements.length;) {
    let end = index;
    while (guard(statements[end])) end += 1;
    if (end - index < 3) {
      out.push(statements[index++]!);
      continue;
    }
    const first = statements[index] as IfStatement;
    const branches = (statements.slice(index + 1, end) as IfStatement[])
      .map(statement => ({test: statement.test, body: statement.consequent}));
    const fallback = statements[end];
    out.push({...first, branches, ...(fallback?.kind === "return"
      ? {alternate: {kind: "block" as const, statements: [fallback]}} : {})});
    index = end + (fallback?.kind === "return" ? 1 : 0);
  }
  return out;
}

function isBreakGuard(statement: Statement | undefined): statement is IfStatement {
  return isGuard(statement) && statement.consequent.statements.length === 1 &&
    statement.consequent.statements[0]!.kind === "break";
}

/** Rejoin the jumps of a loop test without moving an evaluation across work.
 * A head guard is evaluated on every entry, including after `continue`.
 * A latch guard can become `until` only when no continue of this loop can
 * skip it. Body locals retain their scope through the repeat condition. */
function recoverLoopCondition(statement: Extract<Statement, { kind: "while" }>): Statement {
  let { test, body } = statement;
  // An existing condition already explains this loop's entry. Keep explicit
  // body exits in that case instead of enlarging a readable header.
  if (test.kind !== "literal" || test.value !== true) return statement;
  let start = 0;
  while (isBreakGuard(body.statements[start])) {
    const guard = body.statements[start]! as IfStatement;
    const positive = negateTest(guard.test);
    test = test.kind === "literal" && test.value === true ? positive : conjunction(test, positive);
    start += 1;
  }
  if (start > 0) body = { ...body, statements: body.statements.slice(start) };
  if (test.kind === "literal" && test.value === true && !continues(body)) {
    let end = body.statements.length;
    while (isBreakGuard(body.statements[end - 1])) end -= 1;
    if (end < body.statements.length) {
      const tests = (body.statements.slice(end) as IfStatement[]).map(guard => guard.test);
      return { kind: "repeat", body: { ...body, statements: body.statements.slice(0, end) },
        test: tests.reduce(disjunction) };
    }
  }
  return body === statement.body ? statement : { ...statement, body, test };
}

/** Whether a `continue` of the enclosing loop occurs in this block. */
function continues(body: Block): boolean {
  return body.statements.some((statement) => {
    switch (statement.kind) {
      case "continue": return true;
      case "do": return continues(statement.body);
      case "if":
        return continues(statement.consequent) || statement.branches.some((branch) => continues(branch.body)) ||
          (statement.alternate !== undefined && continues(statement.alternate));
      default: return false;
    }
  });
}

function endsInBareReturn(body: Block): boolean {
  const last = body.statements.at(-1);
  return last?.kind === "return" && last.values.length === 0;
}

function blockSize(body: Block): number {
  let size = 0;
  for (const statement of body.statements) {
    size += 1;
    switch (statement.kind) {
      case "if":
        size += blockSize(statement.consequent) + (statement.alternate ? blockSize(statement.alternate) : 0);
        for (const branch of statement.branches) size += blockSize(branch.body);
        break;
      case "while": case "repeat": case "numeric-for": case "generic-for": case "do": case "function-decl":
        size += blockSize(statement.body);
        break;
      default:
        break;
    }
  }
  return size;
}

function guardArm(statement: IfStatement): Block | undefined {
  if (statement.branches.length > 0 || !statement.alternate) return undefined;
  const { consequent, alternate } = statement;
  const guards = (arm: Block, other: Block): boolean =>
    endsInBareReturn(arm) && arm.statements.length > 1 &&
    ((endsInExit(other) && !endsInBareReturn(other)) || (blockSize(arm) <= 3 && blockSize(other) >= blockSize(arm) + 2));
  if (guards(consequent, alternate)) return consequent;
  if (guards(alternate, consequent)) return alternate;
  return undefined;
}

// --------------------------------------------------------------------- exits

/** A bare `return`/`continue` where control would arrive anyway. */
function dropTailExit(statements: Statement[], context: Context): Statement[] {
  const last = statements.at(-1);
  if (!last || (statements.length === 1 && !context.root)) return statements;
  const redundant =
    (context.tail === "function" && last.kind === "return" && last.values.length === 0) ||
    (context.tail === "loop" && last.kind === "continue");
  return redundant ? statements.slice(0, -1) : statements;
}

/** No `else` after an arm that leaves: the rest follows the guard. */
function flattenExits(statements: Statement[], context: Context): Statement[] {
  const out: Statement[] = [];
  statements.forEach((statement, index) => {
    if (statement.kind !== "if") {
      out.push(statement);
      return;
    }
    const following = statements.slice(index + 1);
    const canHoist = (body: Block): boolean => hoistable(body, following, context);
    let current: IfStatement = statement;
    for (;;) {
      const rest = [...current.branches.map((branch) => branch.body), ...(current.alternate ? [current.alternate] : [])];
      if (rest.length === 0) break;
      // When both arms leave, prefer the small exit as the guard over nesting
      // the remaining dispatch behind a negated condition.
      if (current.branches.length === 0 && current.alternate &&
          blockSize(current.alternate) === 1 && endsInExit(current.alternate) &&
          blockSize(current.consequent) > 1 && endsInExit(current.consequent) && canHoist(current.consequent) &&
          negationCost(negateTest(current.test)) <= negationCost(current.test)) {
        out.push({kind: "if", test: negateTest(current.test), consequent: current.alternate, branches: []},
          ...current.consequent.statements);
        return;
      }
      if (endsInExit(current.consequent)) {
        if (current.branches.length > 0 && current.branches.every((branch) => endsInExit(branch.body))) {
          // A ladder of exits stays a ladder; its `else` is what follows it.
          if (!current.alternate || !canHoist(current.alternate)) break;
          out.push({ ...current, alternate: undefined }, ...current.alternate.statements);
          return;
        }
        if (current.branches.length > 0) {
          out.push({ kind: "if", test: current.test, consequent: current.consequent, branches: [] });
          const [next, ...others] = current.branches;
          current = { kind: "if", test: next!.test, consequent: next!.body, branches: others, alternate: current.alternate };
          continue;
        }
        if (!canHoist(current.alternate!)) break;
        out.push({ kind: "if", test: current.test, consequent: current.consequent, branches: [] },
          ...current.alternate!.statements);
        return;
      }
      if (current.branches.length === 0 && current.alternate && endsInExit(current.alternate) &&
          canHoist(current.consequent)) {
        out.push({ kind: "if", test: negateTest(current.test), consequent: current.alternate, branches: [] },
          ...current.consequent.statements);
        return;
      }
      break;
    }
    out.push(current);
  });
  return out;
}

/** Earlier guard recovery may already have detached the smaller return from
 * its `else`. Reorient that terminal pair only when its test becomes no more
 * negative and the larger body's locals cannot escape to following code. */
function preferSmallReturnGuard(statements: Statement[], context: Context): Statement[] {
  const fallback = statements.at(-1);
  const guarded = statements.at(-2);
  if (fallback?.kind !== "return" || !isGuard(guarded) ||
      blockSize(guarded.consequent) <= 1 || !endsInExit(guarded.consequent) ||
      !hoistable(guarded.consequent, [], context)) return statements;
  const positive = negateTest(guarded.test);
  if (negationCost(positive) > negationCost(guarded.test)) return statements;
  return [...statements.slice(0, -2),
    {kind: "if", test: positive, consequent: {kind: "block", statements: [fallback]}, branches: []},
    ...guarded.consequent.statements];
}

/** Moving a branch body into the enclosing block widens the scope of its
 * locals. That is unobservable only when the block ends right there: no
 * later statement or `until` test can name them. */
function hoistable(body: Block, following: Statement[], context: Context): boolean {
  const declares = body.statements.some((statement) =>
    statement.kind === "local" || (statement.kind === "function-decl" && statement.local));
  return !declares || (following.length === 0 && !context.until);
}
/** `if not a then continue end; if not b then continue end; rest`  ->
 * `if a and b then rest end` when the positive test reads clearly better.
 * Consecutive guards are the separate jumps of one `and` condition. */
function wrapNegatedGuards(statements: Statement[], context: Context): Statement[] {
  if (!context.tail || context.until) return statements;
  const leavesTail = (statement: Statement | undefined): statement is IfStatement => {
    if (!isGuard(statement) || statement.consequent.statements.length !== 1) return false;
    const exit = statement.consequent.statements[0]!;
    return (context.tail === "function" && exit.kind === "return" && exit.values.length === 0) ||
      (context.tail === "loop" && exit.kind === "continue");
  };
  let out = statements;
  let index = out.length - 2;
  while (index >= 0) {
    if (!leavesTail(out[index])) {
      index -= 1;
      continue;
    }
    let start = index;
    while (start > 0 && leavesTail(out[start - 1])) start -= 1;
    const guards = out.slice(start, index + 1) as IfStatement[];
    const test = guards.map((guard) => guard.test).reduce(disjunction);
    const positive = negateTest(test);
    const rest = out.slice(index + 1);
    const saved = negationCost(test) - negationCost(positive);
    // A clearly positive test always wins; an equally clear one wins when
    // what it guards is a single statement rather than the rest of the body.
    const small = saved >= 0 && blockSize({ kind: "block", statements: rest }) <= 1;
    if (saved >= 2 || small) {
      const wrapped = mergeEqualArms({ kind: "if", test: positive, consequent: { kind: "block", statements: rest }, branches: [] });
      out = [...out.slice(0, start), wrapped];
    }
    index = start - 1;
  }
  return out;
}
/** `if a then X; continue end; if b then Y end` at a tail is the ladder
 * `if a then X elseif b then Y end`: the first arm skips the second either way. */
function rebuildLadders(statements: Statement[], context: Context): Statement[] {
  if (!context.tail) return statements;
  let out = statements;
  while (out.length >= 2) {
    const last = out[out.length - 1]!;
    const first = out[out.length - 2]!;
    if (last.kind !== "if" || !isGuard(first) || first.consequent.statements.length < 2) break;
    const exit = first.consequent.statements.at(-1)!;
    const leavesTail =
      (context.tail === "function" && exit.kind === "return" && exit.values.length === 0) ||
      (context.tail === "loop" && exit.kind === "continue");
    if (!leavesTail) break;
    const ladder: IfStatement = {
      kind: "if",
      test: first.test,
      consequent: { ...first.consequent, statements: first.consequent.statements.slice(0, -1) },
      branches: [{ test: last.test, body: last.consequent }, ...last.branches],
      alternate: last.alternate,
    };
    out = [...out.slice(0, -2), ladder];
  }
  return out;
}

// -------------------------------------------------------------------- values

function singleStore(statement: Statement): { name: string; value: Expression } | undefined {
  if (statement.kind === "local" && statement.names.length === 1 && statement.values.length === 1) {
    return { name: statement.names[0]!, value: statement.values[0]! };
  }
  if (statement.kind === "assign" && statement.targets.length === 1 && statement.values.length === 1 &&
      statement.targets[0]!.kind === "identifier") {
    return { name: statement.targets[0]!.name, value: statement.values[0]! };
  }
  return undefined;
}

function withStoredValue(statement: Statement, value: Expression): Statement {
  if (statement.kind === "local") return { ...statement, values: [value], types: undefined };
  if (statement.kind === "assign") return { ...statement, values: [value] };
  return statement;
}

/** `if x then x = b end` / `if not x then x = b end`. */
function guardedReassignment(statement: Statement): { name: string; op: "and" | "or"; value: Expression } | undefined {
  if (!isGuard(statement) || statement.consequent.statements.length !== 1) return undefined;
  const store = statement.consequent.statements[0]!;
  const assigned = store.kind === "assign" ? singleStore(store) : undefined;
  if (!assigned || assigned.value.kind === "function-expr") return undefined;
  const test = statement.test;
  if (test.kind === "identifier" && test.name === assigned.name) return { name: assigned.name, op: "and", value: assigned.value };
  if (test.kind === "unary" && test.op === "not" && test.argument.kind === "identifier" &&
      test.argument.name === assigned.name) {
    return { name: assigned.name, op: "or", value: assigned.value };
  }
  return undefined;
}

/** `if c then x = a else x = b end`  ->  `x = if c then a else b`. */
function conditionalAssignment(statement: Statement): Statement {
  if (statement.kind !== "if" || !statement.alternate) return statement;
  const arms = [statement.consequent, ...statement.branches.map((branch) => branch.body), statement.alternate];
  const stores = arms.map((arm) => (arm.statements.length === 1 && arm.statements[0]!.kind === "assign"
    ? singleStore(arm.statements[0]!) : undefined));
  const first = stores[0];
  if (!first || stores.some((store) => !store || store.name !== first.name || store.value.kind === "function-expr" ||
      store.value.kind === "vararg")) return statement;
  // Nested conditionals in one expression stop being readable.
  if (stores.length > 3 || stores.slice(0, -1).some((store) => store!.value.kind === "if-expr")) return statement;
  const value: Expression = simplifyExpression({
    kind: "if-expr",
    test: statement.test,
    consequent: first.value,
    branches: statement.branches.map((branch, index) => ({ test: branch.test, value: stores[index + 1]!.value })),
    alternate: stores.at(-1)!.value,
  });
  return { kind: "assign", targets: [{ kind: "identifier", name: first.name }], values: [value] };
}
