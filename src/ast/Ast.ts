export type BinaryOperator = "+" | "-" | "*" | "/" | "//" | "%" | "^" | ".." | "<" | "<=" | ">" | ">=" | "==" | "~=" | "and" | "or";
export type UnaryOperator = "not" | "-" | "#";

export type AstNode =
  | Chunk
  | Block
  | Statement
  | Expression;

export interface Chunk {
  kind: "chunk";
  body: Block;
}

export interface Block {
  kind: "block";
  statements: Statement[];
}

export type CompoundOperator = "+" | "-" | "*" | "/" | "%" | "..";

export type Statement =
  | LocalDeclaration
  | Assignment
  | CompoundAssignment
  | FunctionDeclaration
  | IfStatement
  | WhileStatement
  | RepeatStatement
  | NumericForStatement
  | GenericForStatement
  | ReturnStatement
  | BreakStatement
  | ContinueStatement
  | ExpressionStatement
  | DoStatement;

export interface LocalDeclaration {
  kind: "local";
  names: string[];
  values: Expression[];
  types?: Array<string | undefined>;
  /** Exact debug scope of a source parallel declaration, before name styling. */
  debugDeclaration?: { prototypeId: number; startPc: number; endPc: number; register: number };
  /** A decompiler-generated snapshot of an overwritten register alias. */
  syntheticValueSnapshot?: true;
  /** Native order requires this expression to be evaluated independently. */
  preserveEvaluationOrder?: true;
  /** Private control flag inserted for a loop's distinct normal-exit tail. */
  syntheticLoopTail?: true;
  /** Producer ownership used to resolve debug names in their actual function. */
  definition?: { prototypeId: number; pc: number; register: number; debugName?: string };
  /** Original writers of each adjacent, fixed scalar RHS of a debug group. */
  slotDefinitions?: Array<LocalDeclaration['definition']>;
}

export interface Assignment {
  kind: "assign";
  targets: Expression[];
  values: Expression[];
}

export interface CompoundAssignment {
  kind: "compound-assign";
  target: Expression;
  op: CompoundOperator;
  value: Expression;
}

export interface FunctionDeclaration {
  kind: "function-decl";
  local: boolean;
  name: string;
  params: string[];
  /** Original slot-zero formal name at prototype entry, before uniquing. */
  firstParameterDebugName?: string;
  genericParams?: string[];
  paramTypes?: Array<string | undefined>;
  returnType?: string;
  isVararg: boolean;
  varargType?: string;
  body: Block;
  /** Source line from the prototype's `lineDefined`, when present. */
  line?: number;
  closureIdentity?: ClosureIdentity;
  creationSite?: {ownerProtoId: number; pc: number};
}

/** A load from the original prototype's constant pool. This is provenance,
 * not a claim that two executions return the same object. */
export interface ClosureIdentity {
  ownerProtoId: number;
  constantIndex: number;
  childProtoId: number;
  pc: number;
  captureCount: number;
  captureNames?: readonly string[];
  /** A recovered factory needs this direct immutable initializer at O2. */
  inlineCaptureInitializer?: boolean;
}

export interface IfStatement {
  kind: "if";
  test: Expression;
  consequent: Block;
  branches: Array<{ test: Expression; body: Block }>;
  alternate?: Block;
}

export interface WhileStatement {
  kind: "while";
  test: Expression;
  body: Block;
}

export interface RepeatStatement {
  kind: "repeat";
  body: Block;
  test: Expression;
}

export interface NumericForStatement {
  kind: "numeric-for";
  name: string;
  nativeIteratorName?: string;
  start: Expression;
  stop: Expression;
  step?: Expression;
  body: Block;
}

export interface GenericForStatement {
  kind: "generic-for";
  names: string[];
  nativeIteratorNames?: Array<string | undefined>;
  iterators: Expression[];
  body: Block;
}

export interface ReturnStatement {
  kind: "return";
  values: Expression[];
  nativeReturn?: { prototypeId: number; pc: number; register?: number };
}

export interface BreakStatement {
  kind: "break";
}

export interface ContinueStatement {
  kind: "continue";
}

export interface ExpressionStatement {
  kind: "expression-stmt";
  expression: Expression;
}

export interface DoStatement {
  kind: "do";
  body: Block;
  /** Added solely to bound recovered locals, not an authored block line. */
  generatedLifetimeScope?: true;
}

export type Expression =
  | Identifier
  | Literal
  | VarargExpression
  | UnaryExpression
  | BinaryExpression
  | CallExpression
  | MethodCallExpression
  | IndexExpression
  | PropertyExpression
  | TableExpression
  | FunctionExpression
  | ParenthesizedExpression
  | IfExpression
  | InterpolatedString;

export interface Identifier {
  kind: "identifier";
  name: string;
  /** Slot of a native read/write in a worker shared by multiple closures. */
  nativeUpvalueSlot?: {prototypeId:number; slot:number};
}

export interface Literal {
  kind: "literal";
  value: null | boolean | number | string | bigint;
  /** Literal encoded in the AUX slot of a native equality instruction. */
  nativeNumberTestSite?: {ownerProtoId:number; pc:number};
  /** Exact scalar register definition feeding a native ordered comparison. */
  nativeNumericThresholdSite?: {ownerProtoId:number; pc:number; register:number; loadPc:number};
}

export interface VarargExpression {
  kind: "vararg";
}

export interface UnaryExpression {
  kind: "unary";
  op: UnaryOperator;
  argument: Expression;
}

export interface BinaryExpression {
  kind: "binary";
  op: BinaryOperator;
  left: Expression;
  right: Expression;
  /** Native boolean materialization at a shared register comparison. */
  comparisonSite?: { ownerProtoId:number; pc:number };
  /** The raw VM swapped operand slots after two ordered dynamic reads. */
  nativeReadOrder?: true;
}

export interface CallExpression {
  kind: "call";
  nativeSourceLine?: number;
  callee: Expression;
  args: Expression[];
  open: boolean;
  /** Preserve a bytecode CALL whose activation can observe an environment or
   * own a closure cache. Lowered only by the printer, after cleanup. */
  preserveBoundary?: boolean;
  /** A deliberately recovered factory whose inlining is part of its contract. */
  inlineForIdentity?: boolean;
  /** SSA evaluation points for callee and each source argument, before
   * closure presentation. Missing entries do not prove evaluation order. */
  evaluation?: {ownerProtoId: number; pc: number; operandPcs: readonly (number | undefined)[]};
}

export interface MethodCallExpression {
  kind: "method-call";
  object: Expression;
  name: string;
  args: Expression[];
  open: boolean;
  /** Receiver then arguments. Luau's NAMECALL lookup follows the arguments. */
  evaluation?: {ownerProtoId: number; pc: number; operandPcs: readonly (number | undefined)[]};
}

export interface IndexExpression {
  kind: "index";
  table: Expression;
  key: Expression;
}

export interface PropertyExpression {
  kind: "property";
  object: Expression;
  name: string;
}

export interface TableField {
  /** Reconstruction provenance: SETLIST entries consume positional slots. */
  list?: boolean;
  key?: Expression;
  name?: string;
  value: Expression;
}

export interface TableExpression {
  kind: "table";
  fields: TableField[];
  /** Native allocation provenance. The PC is in the original, not normalized, bytecode. */
  nativeTableSite?: {ownerProtoId:number; pc:number; register:number};
  /** Bounded NEWTABLE reserve with ordered writes into its array part. */
  arrayReservation?: { size: number; indices: number[] };
  /** The noncanonical mixed allocation and its ordered, inert initialization keys. */
  mixedReservation?: { arraySize: number; hashLog: number; keys: (number | string)[] };
  /** Exact one-key DUPTABLE reservation; unrelated later stores stay explicit. */
  templateKeys?: readonly [string];
}

export interface FunctionExpression {
  kind: "function-expr";
  nativeSingleLineBody?: true;
  nativeLastBodyLine?: number;
  /** Actual prototype debug name, never an inferred binding name. */
  debugName?: string;
  params: string[];
  /** Original slot-zero formal name at prototype entry, before uniquing. */
  firstParameterDebugName?: string;
  genericParams?: string[];
  paramTypes?: Array<string | undefined>;
  returnType?: string;
  isVararg: boolean;
  varargType?: string;
  body: Block;
  /** Source line from the prototype's `lineDefined`, when present. */
  line?: number;
  closureIdentity?: ClosureIdentity;
  creationSite?: {ownerProtoId: number; pc: number};
}

export interface IfExpressionBranch {
  test: Expression;
  value: Expression;
}

export interface IfExpression {
  kind: "if-expr";
  /** Literal branch copy and jump recovered from original bytecode. */
  nativeExplicitChoice?: true;
  test: Expression;
  consequent: Expression;
  branches: IfExpressionBranch[];
  alternate: Expression;
}

export interface InterpolatedPart {
  kind: "text" | "expr";
  value: string | Expression;
}

export interface InterpolatedString {
  kind: "interp";
  parts: InterpolatedPart[];
}

export interface ParenthesizedExpression {
  kind: "paren";
  expression: Expression;
}

export function ident(name: string): Identifier {
  return { kind: "identifier", name };
}

export function lit(value: Literal["value"]): Literal {
  return { kind: "literal", value };
}

export function block(statements: Statement[] = []): Block {
  return { kind: "block", statements };
}

export function chunk(statements: Statement[]): Chunk {
  return { kind: "chunk", body: block(statements) };
}

/** Clone our plain AST records without serializing numeric primitives.
 * structuredClone canonicalizes NaNs, losing their observable sign bits. Keep
 * shared node identities within the copy while detaching all mutable records. */
export function cloneAst<T>(value: T, copies = new Map<object, object>()): T {
  const copy = (node: unknown): unknown => {
    if (node === null || typeof node !== "object") return node;
    const previous = copies.get(node);
    if (previous) return previous;
    const result: object = Array.isArray(node) ? new Array(node.length) : {};
    copies.set(node, result);
    const source = node as Record<string, unknown>, target = result as Record<string, unknown>;
    for (const key of Object.keys(source)) target[key] = copy(source[key]);
    return result;
  };
  return copy(value) as T;
}
