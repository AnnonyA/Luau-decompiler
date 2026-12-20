import { analyzeBindings } from "../analysis/Bindings.js";
import type { Block, Chunk, Expression, Literal, Statement, TableExpression, TableField } from "../ast/Ast.js";
import { isValidIdentifier } from "../reconstruct/Naming.js";
import { escapedByte } from "../decode/BytecodeString.js";
import { formatInteger, formatNumber } from "../decode/Constant.js";
import { analyzePrinterBindings, type PrintedFunction, type PrinterBindings } from "./PrinterBindings.js";
import { analyzeCallBoundaries, type CallBoundaryPresentation } from "./CallBoundaries.js";
import { scalarFormatInterpolation } from "./FormatInterpolation.js";

const PREC: Record<string, number> = {
  or: 1,
  and: 2,
  "==": 3,
  "~=": 3,
  "<": 3,
  "<=": 3,
  ">": 3,
  ">=": 3,
  "..": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "//": 6,
  "%": 6,
  unary: 7,
  "^": 8,
};

export interface PrintOptions {
  indent?: "tab" | 2 | 4;
  unicodeStrings?: boolean;
  upvalueComments?: boolean;
  functionLineComments?: boolean;
  preferConst?: boolean;
  interpolatedStrings?: boolean;
  /** Physical source lines that precede the printed code in an export. */
  nativeLinePrefix?: number;
}

export function printLuau(ast: Chunk, options: PrintOptions = {}): string {
  const bindings = analyzePrinterBindings(ast.body, options.preferConst ?? false, options.upvalueComments ?? false);
  const fixedCallbacks:Map<Expression,Extract<Expression,{kind:"function-expr"}>> = new Map();
  const forwarders=new Map<Expression,number>();
  if (options.nativeLinePrefix!==undefined) {
    const lexical=analyzeBindings(ast.body);
    for(const f of lexical.bindings){
      const d=f.declaration;
      if(d.kind!=="function-decl"||!d.local||!d.creationSite||f.declarationIndex!==undefined||
         f.scope!==ast.body||f.writes.length||!d.isVararg)continue;
      const first=d.body.statements[0];
      const result=first?.kind==="local"&&first.names.length===1&&first.values.length===1?first.values[0]:undefined;
      const c=result?.kind==="table"&&result.fields.length===1&&!result.fields[0]!.key&&!result.fields[0]!.name
        ? result.fields[0]!.value : undefined;
      if(c?.kind!=="call"||c.callee.kind!=="identifier"||c.callee.name!=="pcall"||!c.evaluation||
         c.args.length!==2||c.args[0]?.kind!=="identifier"||c.args[1]?.kind!=="vararg"||
         lexical.globalWrites.has("pcall")||
         lexical.bindings.some(b=>[...b.reads,...b.writes].some(r=>r.node===c.callee)))continue;
      const param=lexical.bindings.find(b=>b.declaration===d&&b.scope===d.body&&
        b.declarationIndex!==undefined&&!b.writes.length&&b.reads.some(r=>r.node===c.args[0]));
      if(param?.declarationIndex===undefined)continue;
      for(const r of f.reads)forwarders.set(r.node,param.declarationIndex);
    }
    for (const binding of lexical.bindings) {
      const declaration=binding.declaration;
      if (binding.captured || binding.writes.length || declaration.kind!=="local" ||
          declaration.names.length!==1 || declaration.values.length!==1 ||
          declaration.values[0]?.kind!=="function-expr") continue;
      for (const use of binding.reads) fixedCallbacks.set(use.node,declaration.values[0]);
    }
  }
  const printer = new Printer(options, bindings, analyzeCallBoundaries(ast.body),fixedCallbacks,forwarders);
  printer.printBlock(ast.body, false, true);
  return printer.finish();
}

class Printer {
  private readonly lines: string[] = [];
  private readonly absoluteAnchors: Array<{line:number;index:number}> = [];
  private indentLevel = 0;
  private exprDepth = 0;
  private pendingBlank = false;
  private readonly unit: string;

  constructor(private readonly options: PrintOptions, private readonly bindings: PrinterBindings,
    private readonly callBoundaries: CallBoundaryPresentation,
    private readonly fixedCallbacks:ReadonlyMap<Expression,Extract<Expression,{kind:"function-expr"}>>=new Map(),
    private readonly forwarders:ReadonlyMap<Expression,number>=new Map()) {
    const indent = options.indent ?? 4;
    this.unit = indent === "tab" ? "\t" : " ".repeat(indent);
  }

  finish(): string {
    while (this.lines.length > 0 && this.lines[this.lines.length - 1] === "") {
      this.lines.pop();
    }
    return `${this.lines.join("\n")}\n`;
  }

  printBlock(body: Block, wrap: boolean, root = false): void {
    if (wrap) {
      this.indentLevel += 1;
    }
    let previous:Statement|undefined;
    const keepLines = root && !this.options.functionLineComments && !this.options.upvalueComments;
    const anchors: Array<{line:number; owner:number; index:number}> = [];
    const compactable = new Set<number>();
    for (let i=0;i<body.statements.length;i++) {
      const statement=body.statements[i]!;
      if (this.indentLevel === 0 && previous && topLevelBoundary(previous,statement)) this.pendingBlank = true;
      const before=this.lines.length;
      // Luau parses break as the last statement of its lexical block.
      // A do block does not change which loop receives the break. Keep
      // trailing declarations in place (a repeat condition can see them).
      if(statement.kind==="break" && i+1<body.statements.length) this.write("do break end");
      else this.printStatement(statement, previous !== undefined);
      let packed = false;
      if (previous && before>0 && this.lines.length===before+1 && !this.options.functionLineComments &&
          !this.options.upvalueComments && this.canShareNativeLine(previous,statement) &&
          !this.lines[before]!.includes("\n")) {
        this.lines[before-1] = this.lines[before-1]!.replace(/;$/u,"") + "; " + this.lines.pop()!.trimStart();
        packed = true;
      } else if (keepLines) {
        const index = this.lines[before] === "" ? before + 1 : before;
        const line = nativeCallbackLine(statement);
        if (line) anchors.push({...line,index});
        if (this.lines.length === index + 1 && isPortableLocal(statement) && !this.lines[index]!.includes("\n"))
          compactable.add(index);
      }
      if (this.options.nativeLinePrefix!==undefined && !this.options.functionLineComments && !this.options.upvalueComments) {
        const index = packed ? before-1 : this.lines[before]==="" ? before+1 : before;
        const native = protectedSingleLine(statement,packed?this.fixedCallbacks:undefined);
        if (this.lines.length===index+1 && native!==undefined && !this.lines[index]!.includes("\n"))
          this.absoluteAnchors.push({line:native,index});
        else if(this.lines.length===index+1&&!packed){
          const forwarded=forwardedCallbackLine(statement,this.forwarders,this.lines[index]!);
          if(forwarded!==undefined)this.absoluteAnchors.push({line:forwarded,index});
        }
      }
      previous=statement;
    }
    if (keepLines && !this.alignProtectedCallOrigins() && anchors.length >= 3) this.alignNativeCallbackLines(anchors,compactable);
    if (wrap) {
      this.indentLevel -= 1;
    }
  }

  /** Line breaks between constructed printer rows are lexical whitespace.
   * Align directly protected one-line callbacks with proved native origins;
   * never split a row or change token text (including strings and comments). */
  private alignProtectedCallOrigins():boolean {
    const prefix=this.options.nativeLinePrefix;
    if (prefix===undefined || prefix<0 || prefix>8 || this.absoluteAnchors.length<3) return false;
    // Keep the ordinary layout whenever it fits. Try a denser fallback
    // with the same line-origin and lexical checks only if it does not.
    return this.tryProtectedCallLayout(prefix,640,224,256) ||
      this.tryProtectedCallLayout(prefix,1280,384,416);
  }

  private tryProtectedCallLayout(prefix:number,budget:number,rowWidth:number,suffixWidth:number):boolean {
    let start=0, current=prefix+1;
    const layout:string[]=[];
    const prefixes=new Map<number,string>();
    for (const {line,index} of this.absoluteAnchors) {
      if (line<current || line>4096 || index<start || index>=this.lines.length) return false;
      let section=this.lines.slice(start,index);
      if(section.length&&prefixes.has(start))section[0]=prefixes.get(start)!+section[0]!.trimStart();
      // Intermediate structured rows may be split at lexical whitespace.
      // Keep the preceding anchor indivisible, including its body rows.
      section=section.flatMap((row,i)=>i===0&&start>0?[row]:safeLayoutRows(row));
      const visual=section.reduce((n,row)=>n+row.split("\n").length,0);
      const target=line-current, delta=visual-target;
      if (Math.abs(delta)>budget) return false;
      budget-=Math.abs(delta);
      if(target===0&&section.length){
        // An early protected line can have a synthetic blank budget of zero
        // (for example the first source callback already follows the header
        // comments). Pack only single physical rows that contain no comment.
        // If this is a later anchor on the same line, it must not have other
        // proved native rows in its prefix.
        if(start!==0||section.some(row=>row.includes("--")||row.includes("\n")))return false;
        const before=section.map(row=>row.trim()).filter(Boolean).join(" ");
        if(before.length+this.lines[index]!.trim().length>256)return false;
        if(before)prefixes.set(index,before+" ");
        section.length=0;
      } else if (delta>0) {
        for (let remaining=delta;remaining>0;remaining--) {
          let best=-1,score=Infinity;
          for (let j=1;j<section.length;j++) {
            const left=section[j-1]!,right=section[j]!;
            if (left.includes("--") || left.includes("\n") || right.includes("\n")) continue;
            const n=!left.trim()||!right.trim()?0:left.trim().length+right.trim().length;
            if (n>rowWidth || n>=score) continue;
            best=j;score=n;if(n===0)break;
          }
          if(best<0){
            // When the preceding protected callback occupies the entire
            // budget, the final ordinary row can share the next header.
            // Never remove the prior anchor or cross a multiline/comment row.
            if(section.length<=(start===0?0:1))return false;
            const row=section.at(-1)!, first=this.lines[index]!.split("\n",1)[0]!;
            const combined=row.trim()+" "+(prefixes.get(index)??"");
            if(row.includes("--")||row.includes("\n")||combined.length+first.trim().length>suffixWidth)return false;
            section.pop();
            prefixes.set(index,combined.trimStart());
            continue;
          }
          const a=section[best-1]!,b=section[best]!;
          section.splice(best-1,2,a.trim()&&b.trim()?a.trimEnd()+" "+b.trimStart():a.trim()?a:b);
        }
      } else for (let n=0;n<-delta;n++) section.push("");
      layout.push(...section);
      start=index;
      current=line;
    }
    const rest=this.lines.slice(start);
    if(rest.length&&prefixes.has(start))rest[0]=prefixes.get(start)!+rest[0]!.trimStart();
    layout.push(...rest);
    this.lines.splice(0,this.lines.length,...layout);
    return true;
  }

  /** Preserve relative native lines of adjacent callback invocations. Only
   * edit statement boundaries, never literal or argument text. Existing
   * neutral locals can share the call's line when the compiler split one
   * original source line into more than one reconstructed declaration. */
  private alignNativeCallbackLines(
    anchors: ReadonlyArray<{line:number; owner:number; index:number}>,
    compactable: ReadonlySet<number>,
  ): void {
    const offset = [0];
    for (const line of this.lines) {
      let width = 1;
      for (const ch of line) if (ch === "\n") width++;
      offset.push(offset.at(-1)! + width);
    }
    const insert = new Map<number,number>(), remove = new Set<number>(), prefix = new Map<number,string>();
    let budget = 72;
    for (let i=1;i<anchors.length && budget>0;i++) {
      const last=anchors[i-1]!, next=anchors[i]!;
      const span=next.line-last.line, rendered=offset[next.index]!-offset[last.index]!;
      if (last.owner!==next.owner || span<=0 || span>48 || rendered<=0) continue;
      const delta=span-rendered;
      if (!delta || Math.abs(delta)>Math.min(10,budget)) continue;
      if (delta>0) {
        insert.set(next.index,delta); budget-=delta;
        continue;
      }
      const blanks:number[]=[];
      for (let j=next.index-1;j>last.index && blanks.length < -delta;j--)
        if (this.lines[j] === "") blanks.push(j);
      const pack = -delta-blanks.length;
      let merged:string|undefined, at=next.index-1;
      if (pack===1) {
        while (blanks.includes(at)) at--;
        const local=this.lines[at], first=this.lines[next.index]!.split("\n",1)[0]!;
        if (at>last.index && compactable.has(at) && local && local.length+first.length<=120)
          merged=`${local.replace(/;$/u,"")}; `;
      }
      if (pack!==0 && merged===undefined) continue;
      for (const j of blanks) remove.add(j);
      if (merged!==undefined) {remove.add(at);prefix.set(next.index,merged);}
      budget+=delta;
    }
    if (!insert.size && !remove.size) return;
    const layout:string[]=[];
    for (let i=0;i<this.lines.length;i++) {
      const gap=insert.get(i) ?? 0;
      if (gap) layout.push(...Array<string>(gap).fill(""));
      if (!remove.has(i)) layout.push((prefix.has(i)?prefix.get(i)!+this.lines[i]!.trimStart():this.lines[i]!));
    }
    this.lines.length=0;
    for (const line of layout) this.lines.push(line);
  }

  private write(text: string, followsStatement = false): void {
    // A newline before '(' can continue the preceding call or initializer.
    if (followsStatement && text.startsWith("(")) this.lines[this.lines.length - 1] += ";";
    if (this.pendingBlank && this.lines.length > 0 && this.lines[this.lines.length - 1] !== "") {
      this.lines.push("");
    }
    this.pendingBlank = false;
    this.lines.push(`${this.unit.repeat(this.indentLevel)}${text}`);
  }

  private printStatement(statement: Statement, followsStatement: boolean): void {
    switch (statement.kind) {
      case "local": {
        const names = formatTypedNames(statement.names, statement.types);
        const keyword = this.bindings.constants.has(statement) ? "const" : "local";
        if (statement.values.length === 0) {
          this.write(`${keyword} ${names}`);
        } else {
          this.write(`${keyword} ${names} = ${this.expressionList(statement.values, statement.names.length === statement.values.length)}`);
        }
        break;
      }
      case "assign":
        // Named function assignment writes the same existing cell. Keep the
        // forward local: converting this into `local function` can replace a
        // REF cell already captured by another closure.
        if (statement.targets.length === 1 && statement.values.length === 1 &&
            statement.targets[0]!.kind === "identifier" && statement.values[0]!.kind === "function-expr" &&
            statement.values[0]!.debugName === statement.targets[0]!.name) {
          this.namedFunction(statement.values[0]!, statement.targets[0]!.name, false);
          break;
        }
        this.write(
          `${statement.targets.map((target) => this.expr(target)).join(", ")} = ${this.expressionList(
            statement.values, statement.targets.length === statement.values.length)}`,
          followsStatement,
        );
        if (statement.values.some(value => value.kind === "function-expr")) this.pendingBlank = true;
        break;
      case "compound-assign":
        this.write(`${this.expr(statement.target)} ${statement.op}= ${this.scalarExpression(statement.value)}`, followsStatement);
        break;
      case "function-decl": {
        this.namedFunction(statement, statement.name, statement.local);
        break;
      }
      case "if": {
        this.write(`if ${this.scalarExpression(statement.test)} then`);
        this.printBlock(statement.consequent, true);
        // Late reconstruction can leave another if as the sole statement
        // in else. No statements or bindings exist in the intervening block;
        // the next condition and each branch therefore keep the same scope.
        let chain = statement;
        for (;;) {
          for (const branch of chain.branches) {
            this.write(`elseif ${this.scalarExpression(branch.test)} then`);
            this.printBlock(branch.body, true);
          }
          const next = chain.alternate?.statements[0];
          if (chain.alternate?.statements.length === 1 && next?.kind === "if") {
            this.write(`elseif ${this.scalarExpression(next.test)} then`);
            this.printBlock(next.consequent, true);
            chain = next;
            continue;
          }
          if (chain.alternate) {
            this.write("else");
            this.printBlock(chain.alternate, true);
          }
          break;
        }
        this.write("end");
        break;
      }
      case "while":
        this.write(`while ${this.scalarExpression(statement.test)} do`);
        this.printBlock(statement.body, true);
        this.write("end");
        break;
      case "repeat":
        this.write("repeat");
        this.printBlock(statement.body, true);
        this.write(`until ${this.scalarExpression(statement.test)}`);
        break;
      case "numeric-for": {
        const step = statement.step ? `, ${this.scalarExpression(statement.step)}` : "";
        this.write(`for ${statement.name} = ${this.scalarExpression(statement.start)}, ${this.scalarExpression(statement.stop)}${step} do`);
        this.printBlock(statement.body, true);
        this.write("end");
        break;
      }
      case "generic-for":
        this.write(`for ${statement.names.join(", ")} in ${this.expressionList(statement.iterators)} do`);
        this.printBlock(statement.body, true);
        this.write("end");
        break;
      case "return":
        this.write(statement.values.length === 0 ? "return" : `return ${this.expressionList(statement.values)}`);
        break;
      case "break":
        this.write("break");
        break;
      case "continue":
        this.write("continue");
        break;
      case "expression-stmt":
        this.write(this.expr(statement.expression), followsStatement);
        break;
      case "do": {
        this.write("do");
        const header=this.lines.length-1;
        this.printBlock(statement.body, true);
        const first=this.lines[header+1];
        if (statement.generatedLifetimeScope && !this.options.functionLineComments && !this.options.upvalueComments &&
            first && !first.includes("\n") && beginsNativeSingleLineCallback(statement.body.statements[0])) {
          // The reconstructed scope saves registers, not a source line.
          // Keep it without adding a line before the proved callback.
          this.lines[header] += " " + first.trimStart();
          this.lines.splice(header+1,1);
          // This merges the first actual callback row into the generated
          // header. Retarget its anchor and shift all later nested anchors.
          for (const anchor of this.absoluteAnchors) if (anchor.index>header) anchor.index--;
        }
        this.write("end");
        break;
      }
    }
  }

  /** An enclosing single-value context already adjusts calls and varargs.
   * Keep the AST's adjustment and every callee group intact; omit only the
   * redundant outer spelling. Other parentheses may encode precedence or
   * function naming and are never removed here. */
  private scalarExpression(expression: Expression, parent = 0, right = false): string {
    let inner = expression;
    while (inner.kind === "paren") inner = inner.expression;
    const interpolation = this.options.interpolatedStrings === false ? undefined : scalarFormatInterpolation(inner, this.bindings.isRuntimeFormatArgument);
    if (interpolation) return this.expr(interpolation, parent, right);
    return this.expr(inner.kind === "call" || inner.kind === "method-call" || inner.kind === "vararg"
      ? inner : expression, parent, right);
  }

  private expressionList(values: readonly Expression[], scalarTail = false): string {
    return values.map((value, index) => {
      if (scalarTail || index + 1 < values.length) return this.scalarExpression(value);
      // A native fixed-result format call was grouped to close its arity.
      // A backtick expression is itself one value, even in tail position.
      // Keep arbitrary call groups and groups acting as a callee/receiver.
      if (value.kind === "paren" && this.options.interpolatedStrings !== false) {
        let inner = value.expression;
        while (inner.kind === "paren") inner = inner.expression;
        const interp = inner.kind === "interp" ? inner :
          scalarFormatInterpolation(inner, this.bindings.isRuntimeFormatArgument);
        if (interp) return this.expr(interp);
      }
      return this.expr(value);
    }).join(", ");
  }

  private expr(expression: Expression, parent = 0, right = false): string {
    switch (expression.kind) {
      case "identifier":
        return expression.name;
      case "literal": {
        const text = literalToSource(expression.value, this.options.unicodeStrings ?? true);
        // Negative numeric literals parse as unary minus, below exponentiation.
        // Preserve the base in (-2)^n and (-0)^n, including integer literals.
        return text.startsWith("-") && parent > (PREC.unary ?? 7) ? `(${text})` : text;
      }
      case "vararg":
        return "...";
      case "unary": {
        const prec = PREC.unary ?? 7;
        const arg = this.scalarExpression(expression.argument, prec);
        // Two adjacent minus signs form a Luau line comment, not two unary
        // negations. This also applies to negative numeric literals (-(-4)).
        const safeArg = expression.op === "-" && arg.startsWith("-") ? `(${arg})` : arg;
        const space = expression.op === "not" ? " " : "";
        const text = `${expression.op}${space}${safeArg}`;
        return prec < parent ? `(${text})` : text;
      }
      case "binary": {
        const prec = PREC[expression.op] ?? 0;
        const assocRight = expression.op === "^" || expression.op === "..";
        const left = this.scalarExpression(expression.left, prec, false);
        // A chain of the same short-circuit operator visits the same operands
        // in order and returns the same single value with either grouping.
        const logicalChain = (expression.op === "and" || expression.op === "or") &&
          expression.right.kind === "binary" && expression.right.op === expression.op;
        const rightText = this.scalarExpression(expression.right, prec, !logicalChain);
        const text = `${left} ${expression.op} ${rightText}`;
        if (prec < parent || (prec === parent && right !== assocRight)) {
          return `(${text})`;
        }
        return text;
      }
      case "call": {
        // Official Luau 9d7748a4 / c87565b8 Compiler.cpp getFunctionExpr
        // and Builtins.cpp getBuiltin do not follow binary expressions. The
        // true left operand keeps the original CALL boundary while evaluating
        // the callee exactly once, before its arguments, and adjusting it to
        // one value. Unlike a truthiness test of the callee, this also keeps
        // false/nil callees and their error behavior unchanged.
        const callee = expression.preserveBoundary && !expression.inlineForIdentity && !this.callBoundaries.direct.has(expression)
          ? this.callBoundaries.grouped.has(expression)
            ? expression.callee.kind === "paren" ? this.expr(expression.callee) : `(${this.expr(expression.callee)})`
            : `(true and ${this.expr(expression.callee, PREC.and, true)})`
          : this.callCallee(expression.callee);
        const call = `${callee}(${this.expressionList(expression.args)})`;
        return expression.inlineForIdentity ? `(${call})` : call;
      }
      case "method-call":
        return `${this.memberObject(expression.object)}:${expression.name}(${this.expressionList(expression.args)})`;
      case "index":
        return `${this.memberObject(expression.table)}[${this.scalarExpression(expression.key)}]`;
      case "property":
        return isValidIdentifier(expression.name)
          ? `${this.memberObject(expression.object)}.${expression.name}`
          : `${this.memberObject(expression.object)}[${quote(expression.name, this.options.unicodeStrings ?? true)}]`;
      case "table":
        return this.table(expression);
      case "function-expr": {
        const header = `function${formatGenerics(expression.genericParams)}(${formatParams(expression.params, expression.isVararg, expression.paramTypes, expression.varargType)})${
          expression.returnType ? `: ${expression.returnType}` : ""
        }`;
        const inline=expression.nativeSingleLineBody && !this.options.upvalueComments && !this.options.functionLineComments
          ? this.compactNativeBody(expression.body) : undefined;
        const text=inline!==undefined && !inline.includes("\n")
          ? `${header} ${inline} end` : `${header}\n${this.nested(expression)}end`;
        return parent > 0 ? `(${text})` : text;
      }
      case "if-expr": {
        const branches = expression.branches
          .map((branch) => ` elseif ${this.scalarExpression(branch.test)} then ${this.scalarExpression(branch.value)}`)
          .join("");
        const text = `if ${this.scalarExpression(expression.test)} then ${this.scalarExpression(expression.consequent)}${branches} else ${this.scalarExpression(expression.alternate)}`;
        // A conditional expression has lower precedence than operators. It
        // must be grouped when the recovered AST uses it as an operand.
        return parent > 0 ? `(${text})` : text;
      }
      case "interp":
        return `\`${expression.parts.map((part) => this.interpPart(part)).join("")}\``;
      case "paren": {
        // A retained group is a scalar context too. Keep the group itself:
        // it can also be the required primary expression of a call/index.
        const interpolation = this.options.interpolatedStrings === false ? undefined : scalarFormatInterpolation(expression.expression, this.bindings.isRuntimeFormatArgument);
        if (interpolation) return `(${this.expr(interpolation)})`;
        return `(${this.expr(expression.expression)})`;
      }
    }
  }

  private callCallee(expression: Expression): string {
    if (
      expression.kind === "identifier" ||
      expression.kind === "property" ||
      expression.kind === "index" ||
      expression.kind === "call" ||
      expression.kind === "method-call" ||
      expression.kind === "paren"
    ) {
      return this.expr(expression);
    }
    return `(${this.expr(expression)})`;
  }

  private memberObject(expression: Expression): string {
    if (
      expression.kind === "identifier" ||
      expression.kind === "property" ||
      expression.kind === "index" ||
      expression.kind === "call" ||
      expression.kind === "method-call" ||
      expression.kind === "paren"
    ) {
      return this.expr(expression);
    }
    // Luau requires a parenthesized primary expression as the receiver for
    // indexing and colon calls. A string/number literal cannot be followed
    // directly by ':method', '.field', or '[key]'.
    return `(${this.expr(expression)})`;
  }

  private interpPart(part: { kind: "text" | "expr"; value: string | Expression }): string {
    if (part.kind === "text") {
      return escapeInterp(String(part.value), this.options.unicodeStrings ?? true);
    }
    const value = this.scalarExpression(part.value as Expression);
    // The interpolation lexer rejects adjacent opening braces. A table
    // expression needs a primary group to distinguish it from `{{`.
    return `{${value.startsWith("{") ? `(${value})` : value}}`;
  }

  private table(expression: TableExpression): string {
    const mixed = this.emitMixedReservation(expression);
    if (mixed !== undefined) return mixed;
    let { fields } = expression;
    const r = expression.arrayReservation;
    // Recheck the shape against the final AST: later transforms can rewrite
    // a constructor. Padding must not replace their fields or scalarize a pack.
    if (r && Number.isInteger(r.size) && r.size <= 16 && r.size > 0 &&
        r.indices.length === fields.length) {
      const padded = Array.from({ length: r.size }, (): TableField => ({ value: { kind: "literal", value: null } }));
      let positional = 1;
      let usable = true;
      for (const [index, field] of fields.entries()) {
        const key = field.key ? field.key.kind === "literal" && field.key.value : positional++;
        if (field.name !== undefined || typeof key !== "number" || key !== r.indices[index] ||
            key < 1 || key > r.size || field.value.kind === "call" || field.value.kind === "method-call" ||
            field.value.kind === "vararg") { usable = false; break; }
        padded[key - 1] = { value: field.value };
      }
      if (usable) fields = padded;
    }
    if (fields.length === 0) return "{}";
    this.exprDepth += 1;
    const parts = fields.map((field, index) => {
      if (field.name) {
        const keepsFunctionName = field.value.kind !== "function-expr" || field.value.debugName === field.name;
        const key = isValidIdentifier(field.name) && keepsFunctionName
          ? field.name : `[${quote(field.name, this.options.unicodeStrings ?? true)}]`;
        return `${key} = ${this.scalarExpression(field.value)}`;
      }
      if (field.key) {
        // The record spelling keeps the same constant string key. A direct
        // function literal is special: the parser assigns it the field name,
        // which is observable through debug.info, so retain its proven name.
        if (field.key.kind === "literal" && typeof field.key.value === "string" &&
            isValidIdentifier(field.key.value) &&
            (field.value.kind !== "function-expr" || field.value.debugName === field.key.value)) {
          return `${field.key.value} = ${this.scalarExpression(field.value)}`;
        }
        return `[${this.scalarExpression(field.key)}] = ${this.scalarExpression(field.value)}`;
      }
      return index + 1 < fields.length ? this.scalarExpression(field.value) : this.expr(field.value);
    });
    this.exprDepth -= 1;
    const nestedRecord = this.exprDepth > 0 && fields.length >= 3 && fields.every(field=>field.name || field.key);
    if (nestedRecord || parts.some(part=>part.includes("\n")) || parts.join(", ").length > 80) {
      const inner = parts.map((part) => `${this.unit.repeat(this.indentLevel + this.exprDepth + 1)}${part},`).join("\n");
      return `{\n${inner}\n${this.unit.repeat(this.indentLevel + this.exprDepth)}}`;
    }
    return `{ ${parts.join(", ")} }`;
  }

  private emitMixedReservation(table: TableExpression): string | undefined {
    const r = table.mixedReservation;
    if (!r || !Number.isInteger(r.arraySize) || r.arraySize < 1 || r.arraySize > 16 ||
        !Number.isInteger(r.hashLog) || r.hashLog < 1 || r.hashLog > 5 || table.fields.length !== r.keys.length) return undefined;
    const writes: string[] = [];
    let positional = 1;
    for (const [i, f] of table.fields.entries()) {
      const key = f.name ?? (f.key ? f.key.kind === "literal" && f.key.value : positional++);
      if (!Object.is(key, r.keys[i]) || (typeof key !== "number" && typeof key !== "string") || f.value.kind !== "literal") return undefined;
      writes.push(`t[${this.expr({ kind: "literal", value: key })}] = ${this.expr(f.value)}`);
    }
    // A trailing vararg reserves zero array slots at compile time. SETLIST
    // grows the array and rebuilds the hash at its existing capacity, dropping
    // the nil-valued seed nodes. No library lookup and no user code runs in
    // these helpers. Their arguments live in a small separate register frame.
    const seedCount = r.hashLog === 1 ? 1 : (2 ** (r.hashLog - 2)) + 1;
    const seed = Array.from({ length: seedCount }, (_, i) => `[-${i + 1}] = nil`).join(", ");
    const args = Array<string>(r.arraySize).fill("nil").join(", ");
    const base = this.unit.repeat(this.indentLevel + this.exprDepth);
    const inner = base + this.unit;
    return `(function(...)\n${[ `local t = (function(...) return { ${seed}, ... } end)(${args})`, ...writes, "return t" ]
      .map(line => inner + line).join("\n")}\n${base}end)()`;
  }

  private namedFunction(fn: PrintedFunction, name: string, local: boolean): void {
    this.write(`${local ? "local function " : "function "}${name}${formatGenerics(fn.genericParams)}(${formatParams(fn.params, fn.isVararg, fn.paramTypes, fn.varargType)})${
      fn.returnType ? `: ${fn.returnType}` : ""}`);
    this.indentLevel += 1;
    this.functionComments(fn);
    this.printBlock(fn.body, false);
    this.indentLevel -= 1;
    this.write("end");
    this.pendingBlank = true;
  }

  private functionComments(fn: PrintedFunction): void {
    if (this.options.functionLineComments && Number.isSafeInteger(fn.line) && fn.line! > 0) {
      this.write(`-- Line: ${fn.line}`);
    }
    const captures = this.bindings.captures.get(fn);
    if (this.options.upvalueComments && captures?.size) {
      const names = [...captures].map(name => name.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " "));
      this.write(`-- Upvalues: ${names.join(", ")}`);
    }
  }

  private canShareNativeLine(previous:Statement,next:Statement):boolean {
    const fn=previous.kind==="local" && previous.names.length===1 && previous.values.length===1
      ? previous.values[0]:undefined;
    if(fn?.kind!=="function-expr" || !fn.line || !fn.creationSite)return false;
    const value=(next.kind==="local"||next.kind==="assign") && next.values.length===1
      ? next.values[0] : next.kind==="expression-stmt" ? next.expression : undefined;
    if(value?.kind==="function-expr")
      return fn.nativeSingleLineBody===true && value.nativeSingleLineBody===true && value.line===fn.line &&
        value.creationSite?.ownerProtoId===fn.creationSite.ownerProtoId;
    // CALL's debug line is the start of the source call expression,
    // even when an anonymous argument extends to following lines.
    return value?.kind==="call" && value.nativeSourceLine===fn.line &&
      fn.nativeLastBodyLine!==undefined &&
      value.evaluation?.ownerProtoId===fn.creationSite.ownerProtoId && previous.kind==="local" &&
      value.args.some(x=>x.kind==="identifier" && x.name===previous.names[0]);
  }

  /** Use one physical line only where native debug info proves a one-line
   * closure and its reconstructed block fits the small unambiguous subset. */
  private compactNativeBody(body:Block,depth=0):string|undefined {
    if (depth>1 || body.statements.length>3) return undefined;
    const parts:string[]=[];
    for (const statement of body.statements) {
      let text:string;
      switch(statement.kind) {
        case "return":
          text=statement.values.length?`return ${this.expressionList(statement.values)}`:"return"; break;
        case "expression-stmt":
          text=this.expr(statement.expression); break;
        case "local": {
          const names=formatTypedNames(statement.names,statement.types);
          const keyword=this.bindings.constants.has(statement)?"const":"local";
          text=statement.values.length?`${keyword} ${names} = ${this.expressionList(statement.values,statement.names.length===statement.values.length)}`:`local ${names}`;
          break;
        }
        case "if": {
          if(statement.branches.length || statement.alternate)return undefined;
          const inner=this.compactNativeBody(statement.consequent,depth+1);
          if(inner===undefined)return undefined;
          text=`if ${this.scalarExpression(statement.test)} then ${inner} end`;break;
        }
        default: return undefined;
      }
      if(text.includes("\n"))return undefined;
      parts.push(text);
    }
    const result=parts.join("; ");
    return result.length<=128?result:undefined;
  }

  private nested(fn: PrintedFunction): string {
    const nested = new Printer(this.options, this.bindings, this.callBoundaries, this.fixedCallbacks, this.forwarders);
    // Function fields begin at their record's field depth, not at the
    // surrounding statement. Keep both body and end aligned to that field.
    const expressionLevel = this.indentLevel + this.exprDepth;
    nested.indentLevel = expressionLevel + 1;
    nested.functionComments(fn);
    nested.printBlock(fn.body, false);
    const body = nested.lines.length === 0 ? "" : nested.lines.join("\n") + "\n";
    return body + this.unit.repeat(expressionLevel);
  }
}

/** Protect comments, long brackets and interpolated strings conservatively.
 * A quoted string's newline is not a separator, even after a continuation. */
function safeLayoutRows(row:string):string[]{
  if(!row.includes("\n"))return [row];
  let quoted:string|undefined;
  for(let i=0;i<row.length;i++){
    const c=row[i]!;
    if(quoted){
      if(c==="\n"||c==="\r")return [row];
      if(c==="\\"){
        i++;
        if(row[i]==="\n"||row[i]==="\r")return [row];
      }else if(c===quoted)quoted=undefined;
      continue;
    }
    if(c==='"'||c==="'"){quoted=c;continue;}
    if(c==="`"||row.startsWith("--",i))return [row];
    if(c==="["){
      let next=i+1;
      while(row[next]==="=")next++;
      if(row[next]==="[")return [row];
    }
  }
  return quoted?[row]:row.split("\n");
}

/** Preserve the line of a single native body row handed to a proved
 * lexically bound protected-call wrapper. Keep the entire function row
 * indivisible so its interior offset is unchanged by the global layout. */
function forwardedCallbackLine(statement:Statement,forwarders:ReadonlyMap<Expression,number>,row:string):number|undefined{
  const c=statement.kind==="expression-stmt"?statement.expression:undefined;
  if(c?.kind!=="call"||!c.evaluation||row.split("\n").length!==3)return;
  const index=forwarders.get(c.callee);
  if(index===undefined||!c.args.slice(0,index).every(a=>a.kind==="literal"||a.kind==="identifier"))return;
  const f=c.args[index], line=c.nativeSourceLine;
  if(line===undefined||!Number.isSafeInteger(line)||line<=0||f?.kind!=="function-expr"||
     f.line!==line||f.creationSite?.ownerProtoId!==c.evaluation.ownerProtoId||
     f.body.statements.length!==1||f.nativeLastBodyLine!==line+1)return;
  return line;
}

function protectedSingleLine(statement:Statement,fixed?:ReadonlyMap<Expression,Extract<Expression,{kind:"function-expr"}>>):number|undefined {
  const call=statement.kind==="local" && statement.values.length===1 ? statement.values[0]
    : statement.kind==="expression-stmt" ? statement.expression : undefined;
  if (call?.kind!=="call" || !call.evaluation || call.callee.kind!=="identifier" ||
      !["pcall","xpcall"].includes(call.callee.name)) return;
  const callback=call.args[0], fn=callback?.kind==="identifier"?fixed?.get(callback):callback, source=call.nativeSourceLine;
  if (source===undefined || !Number.isSafeInteger(source) || source<=0 || fn?.kind!=="function-expr" ||
      !fn.nativeSingleLineBody || fn.line!==source || fn.creationSite?.ownerProtoId!==call.evaluation.ownerProtoId) return;
  return source;
}

function nativeCallbackLine(statement:Statement): {line:number; owner:number} | undefined {
  const call = statement.kind==="expression-stmt" ? statement.expression : undefined;
  if (call?.kind!=="call" || !call.evaluation || !Number.isSafeInteger(call.nativeSourceLine) ||
      call.nativeSourceLine!<=0 || call.callee.kind!=="identifier") return;
  const callbacks = call.args.filter(expr => expr.kind === "function-expr");
  const callback = callbacks.length===1 ? callbacks[0] : undefined;
  if (!callback?.creationSite || callback.creationSite.ownerProtoId!==call.evaluation.ownerProtoId ||
      callback.line!==call.nativeSourceLine || callback.nativeLastBodyLine===undefined) return;
  return {line:call.nativeSourceLine!,owner:call.evaluation.ownerProtoId};
}

function beginsNativeSingleLineCallback(statement:Statement|undefined): boolean {
  const call=statement?.kind==="local" && statement.values.length===1 ? statement.values[0] :
    statement?.kind==="expression-stmt" ? statement.expression : undefined;
  if (call?.kind!=="call" || !call.evaluation || !Number.isSafeInteger(call.nativeSourceLine) || call.nativeSourceLine!<=0) return false;
  const callbacks=call.args.filter(expr=>expr.kind==="function-expr");
  return callbacks.length>0 && callbacks.every(fn=>fn.nativeSingleLineBody &&
    fn.line===call.nativeSourceLine && fn.creationSite?.ownerProtoId===call.evaluation!.ownerProtoId);
}

function isPortableLocal(statement:Statement): boolean {
  return statement.kind==="local" && statement.values.length>0 && statement.values.every(
    value => value.kind==="literal" || (value.kind==="table" && value.fields.length===0));
}

/** Whitespace groups existing statements; it never sorts declarations or moves
 * initialization. Keep a forward local next to its function assignment. */
function topLevelBoundary(previous:Statement,current:Statement):boolean {
  const section=(statement:Statement):string|undefined=>{
    if(statement.kind!=='local' || statement.values.length!==1)return;
    const value=statement.values[0]!;
    if(value.kind==='call' && value.callee.kind==='identifier' && value.callee.name==='require')return 'imports';
    if(value.kind==='method-call' && value.name==='GetService')return 'services';
    if(value.kind==='table' && value.fields.some(field=>field.value.kind==='table'))return 'records';
  };
  const before=section(previous),after=section(current);
  if(before!==after && (before || after))return true;
  const fn=current.kind==='function-decl' ? current.name : current.kind==='assign' &&
    current.targets.length===1 && current.targets[0]!.kind==='identifier' &&
    current.values.length===1 && current.values[0]!.kind==='function-expr' ? current.targets[0]!.name : undefined;
  return !!fn && !(previous.kind==='local' && previous.values.every(value=>value.kind==='literal' && value.value===null) && previous.names.includes(fn));
}

function formatTypedNames(names: string[], types?: Array<string | undefined>): string {
  return names
    .map((name, index) => {
      const type = types?.[index];
      return type ? `${name}: ${type}` : name;
    })
    .join(", ");
}

function formatGenerics(names: readonly string[] | undefined): string {
  return names?.length ? `<${names.join(", ")}>` : "";
}

function formatParams(params: string[], isVararg: boolean, types?: Array<string | undefined>, varargType?: string): string {
  const list = params.map((name, index) => {
    const type = types?.[index];
    return type ? `${name}: ${type}` : name;
  });
  if (isVararg) {
    list.push(varargType ? `...: ${varargType}` : "...");
  }
  return list.join(", ");
}

function escapeInterp(value: string, unicodeStrings: boolean): string {
  const escaped = value.replace(/[\\`{\x00-\x1f\udc80-\udcff]/gu, (char) => {
    switch (char) {
      case "\n": return "\\n";
      case "\r": return "\\r";
      case "\t": return "\\t";
      case "\\": return "\\\\";
      case "`": return "\\`";
      case "{": return "\\{";
      // Three digits prevent a following decimal digit joining the escape.
      default: return `\\${(escapedByte(char) ?? char.charCodeAt(0)).toString().padStart(3, "0")}`;
    }
  });
  return unicodeStrings ? escaped : escapeUnicode(escaped);
}

function literalToSource(value: Literal["value"], unicodeStrings: boolean): string {
  if (value === null) {
    return "nil";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return formatNumber(value);
  }
  if (typeof value === "bigint") {
    return formatInteger(value);
  }
  return quote(value, unicodeStrings);
}

function quote(value: string, unicodeStrings: boolean): string {
  let out = '"';
  for (const char of value) {
    switch (char) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\0":
        out += "\\000";
        break;
      default: {
        const code = char.charCodeAt(0);
        const raw = escapedByte(char);
        out += raw !== undefined || code < 32 ? `\\${(raw ?? code).toString().padStart(3, "0")}` : char;
      }
    }
  }
  return `${unicodeStrings ? out : escapeUnicode(out)}"`;
}

function escapeUnicode(value: string): string {
  const encoder = new TextEncoder();
  return value.replace(/[^\x00-\x7f]/gu, character =>
    [...encoder.encode(character)].map(byte => `\\${byte.toString().padStart(3, "0")}`).join(""));
}

export function hasArtificialComments(source: string): boolean {
  // Ignore '--' inside emitted quoted and interpolated string literals.
  // Run this diagnostic on output with optional annotations disabled: a bare
  // '--' outside literals is the pattern that should trigger it.
  type Frame = { kind: "code"; braces: number } | { kind: "quoted"; quote: string } | { kind: "interpolated" };
  const frames: Frame[] = [{ kind: "code", braces: 0 }];
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    const frame = frames.at(-1)!;
    if (frame.kind === "quoted") {
      if (char === "\\") i++;
      else if (char === frame.quote) frames.pop();
      continue;
    }
    if (frame.kind === "interpolated") {
      if (char === "\\") {
        // A Unicode escape's braces are literal text, not an interpolation.
        if (source[i + 1] === "u" && source[i + 2] === "{") {
          const end = source.indexOf("}", i + 3);
          i = end < 0 ? source.length : end;
        } else i++;
      } else if (char === "`") frames.pop();
      else if (char === "{") frames.push({ kind: "code", braces: 1 });
      continue;
    }
    if (char === '"' || char === "'") {
      frames.push({ kind: "quoted", quote: char });
    } else if (char === "`") {
      frames.push({ kind: "interpolated" });
    } else if (char === "-" && source[i + 1] === "-") {
      return true;
    } else if (char === "{") {
      frame.braces++;
    } else if (char === "}" && frame.braces > 0) {
      frame.braces--;
      if (frame.braces === 0 && frames.length > 1) frames.pop();
    } else if (char === "[") {
      const opening = /^\[(=*)\[/.exec(source.slice(i));
      if (opening) {
        const closing = `]${opening[1]}]`;
        const end = source.indexOf(closing, i + opening[0].length);
        i = end < 0 ? source.length : end + closing.length - 1;
      }
    }
  }
  return false;
}
