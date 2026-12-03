import type { Block, Chunk, Expression, Statement } from "./Ast.js";
import { isValidIdentifier } from "../reconstruct/Naming.js";

export interface ValidationFailure {
  code: string;
  message: string;
}

export function validateAst(ast: Chunk): ValidationFailure[] {
  const failures: ValidationFailure[] = [];
  const scopes: string[][] = [[]];
  visitBlock(ast.body, scopes, 0, failures);
  return failures;
}

function visitBlock(body: Block, scopes: string[][], loopDepth: number, failures: ValidationFailure[]): void {
  scopes.push([]);
  for (const statement of body.statements) {
    visitStatement(statement, scopes, loopDepth, failures);
  }
  scopes.pop();
}

function visitStatement(statement: Statement, scopes: string[][], loopDepth: number, failures: ValidationFailure[]): void {
  switch (statement.kind) {
    case "local":
      for (const value of statement.values) {
        visitExpr(value, scopes, failures);
      }
      for (const name of statement.names) {
        declare(name, scopes, failures);
      }
      break;
    case "assign":
      for (const target of statement.targets) {
        visitExpr(target, scopes, failures);
      }
      for (const value of statement.values) {
        visitExpr(value, scopes, failures);
      }
      break;
    case "compound-assign":
      visitExpr(statement.target, scopes, failures);
      visitExpr(statement.value, scopes, failures);
      break;
    case "function-decl":
      validateGenerics(statement.genericParams, failures);
      if (statement.varargType && !statement.isVararg) failures.push({ code: "ast-vararg-type", message: "Type annotation on an absent vararg" });
      if (statement.local) {
        declare(statement.name, scopes, failures);
      }
      scopes.push([]);
      for (const param of statement.params) {
        declare(param, scopes, failures);
      }
      visitBlock(statement.body, scopes, 0, failures);
      scopes.pop();
      break;
    case "if":
      visitExpr(statement.test, scopes, failures);
      visitBlock(statement.consequent, scopes, loopDepth, failures);
      for (const branch of statement.branches) {
        visitExpr(branch.test, scopes, failures);
        visitBlock(branch.body, scopes, loopDepth, failures);
      }
      if (statement.alternate) {
        visitBlock(statement.alternate, scopes, loopDepth, failures);
      }
      break;
    case "while":
      visitExpr(statement.test, scopes, failures);
      visitBlock(statement.body, scopes, loopDepth + 1, failures);
      break;
    case "repeat":
      visitBlock(statement.body, scopes, loopDepth + 1, failures);
      visitExpr(statement.test, scopes, failures);
      break;
    case "numeric-for":
      visitExpr(statement.start, scopes, failures);
      visitExpr(statement.stop, scopes, failures);
      if (statement.step) {
        visitExpr(statement.step, scopes, failures);
      }
      scopes.push([]);
      declare(statement.name, scopes, failures);
      visitBlock(statement.body, scopes, loopDepth + 1, failures);
      scopes.pop();
      break;
    case "generic-for":
      for (const iterator of statement.iterators) {
        visitExpr(iterator, scopes, failures);
      }
      scopes.push([]);
      for (const name of statement.names) {
        declare(name, scopes, failures);
      }
      visitBlock(statement.body, scopes, loopDepth + 1, failures);
      scopes.pop();
      break;
    case "return":
      for (const value of statement.values) {
        visitExpr(value, scopes, failures);
      }
      break;
    case "break":
    case "continue":
      if (loopDepth <= 0) {
        failures.push({ code: "loop-escape", message: `${statement.kind} is not nested in a loop` });
      }
      break;
    case "expression-stmt":
      visitExpr(statement.expression, scopes, failures);
      break;
    case "do":
      visitBlock(statement.body, scopes, loopDepth, failures);
      break;
  }
}

function visitExpr(expression: Expression, scopes: string[][], failures: ValidationFailure[]): void {
  switch (expression.kind) {
    case "identifier":
      if (!isValidName(expression.name)) {
        failures.push({ code: "identifier", message: `invalid identifier ${expression.name}` });
      }
      break;
    case "literal":
    case "vararg":
      break;
    case "unary":
      visitExpr(expression.argument, scopes, failures);
      break;
    case "binary":
      visitExpr(expression.left, scopes, failures);
      visitExpr(expression.right, scopes, failures);
      break;
    case "call":
      visitExpr(expression.callee, scopes, failures);
      for (const arg of expression.args) {
        visitExpr(arg, scopes, failures);
      }
      break;
    case "method-call":
      visitExpr(expression.object, scopes, failures);
      // Colon syntax requires an identifier; unlike property access, an
      // invalid method name cannot be printed with brackets without changing
      // receiver evaluation and implicit self semantics.
      if (!isValidIdentifier(expression.name)) {
        failures.push({ code: "identifier", message: `invalid method ${expression.name}` });
      }
      for (const arg of expression.args) {
        visitExpr(arg, scopes, failures);
      }
      break;
    case "index":
      visitExpr(expression.table, scopes, failures);
      visitExpr(expression.key, scopes, failures);
      break;
    case "property":
      // Any string key is representable: the Luau printer emits bracket
      // access for keywords or punctuation, e.g. obj["end"].
      visitExpr(expression.object, scopes, failures);
      break;
    case "table":
      for (const field of expression.fields) {
        if (field.key) {
          visitExpr(field.key, scopes, failures);
        }
        visitExpr(field.value, scopes, failures);
      }
      break;
    case "function-expr":
      validateGenerics(expression.genericParams, failures);
      if (expression.varargType && !expression.isVararg) failures.push({ code: "ast-vararg-type", message: "Type annotation on an absent vararg" });
      scopes.push([]);
      for (const param of expression.params) {
        declare(param, scopes, failures);
      }
      visitBlock(expression.body, scopes, 0, failures);
      scopes.pop();
      break;
    case "paren":
      visitExpr(expression.expression, scopes, failures);
      break;
    case "if-expr":
      visitExpr(expression.test, scopes, failures);
      visitExpr(expression.consequent, scopes, failures);
      for (const branch of expression.branches) {
        visitExpr(branch.test, scopes, failures);
        visitExpr(branch.value, scopes, failures);
      }
      visitExpr(expression.alternate, scopes, failures);
      break;
    case "interp":
      for (const part of expression.parts) {
        if (part.kind === "expr" && typeof part.value !== "string") {
          visitExpr(part.value, scopes, failures);
        }
      }
      break;
  }
}

function declare(name: string, scopes: string[][], failures: ValidationFailure[]): void {
  if (!isValidName(name)) {
    failures.push({ code: "identifier", message: `invalid binding ${name}` });
    return;
  }
  scopes[scopes.length - 1]?.push(name);
}

function isValidName(name: string): boolean {
  return isValidIdentifier(name);
}

function validateGenerics(names: readonly string[] | undefined, failures: ValidationFailure[]): void {
  if (!names) return;
  const seen = new Set<string>();
  for (const name of names) {
    if (!isValidIdentifier(name) || seen.has(name)) {
      failures.push({ code: "ast-generic-identifier", message: `Invalid or duplicate generic type parameter: ${name}` });
    }
    seen.add(name);
  }
}
