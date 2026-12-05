import {block, cloneAst, type Block, type Chunk, type Statement, type Expression} from '../ast/Ast.js';
import {analyzeBindings, replaceReferences, type LexicalBinding} from '../analysis/Bindings.js';
import {rewriteRegisterCount} from './RegisterBudget.js';
import {hasNativeScalarFrame,type LifetimeSource} from './NativeScalarFrameLifetimes.js';

/** Close completed lexical lifetimes in large reconstructed blocks. Luau limits
 * active locals, even when most register values are no longer live. This final
 * pass fuses proven ordered argument temporaries, then encloses dependency-
 * closed intervals in do. Captures and writes count as uses; repeat conditions
 * retain body visibility. */
export function boundLocalLifetimes(ast: Chunk, options: {foldSingleUseTemps?: boolean} = {}, source?:LifetimeSource): Chunk {
  const result = cloneAst(ast);
  const visit = (node: unknown, repeatBody = false, parameterCount?: number, site?:{ownerProtoId:number;pc:number}): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {node.forEach(value => visit(value)); return;}
    const record = node as Record<string, unknown>;
    const directFunction = record.kind === 'function-decl' || record.kind === 'function-expr';
    for (const [key, child] of Object.entries(record)) {
      const parameters = directFunction && key === 'body' && Array.isArray(record.params) ? record.params.length : undefined;
      const creation = parameters === undefined ? undefined : (record as unknown as {creationSite?:{ownerProtoId:number;pc:number}}).creationSite;
      visit(child, record.kind === 'repeat' && key === 'body', parameters, creation);
    }
    if (record.kind === 'block' && !repeatBody) closeLifetimes(node as Block, options.foldSingleUseTemps !== false, parameterCount, site, source);
  };
  visit(result);
  return result;
}

const scalarMath = new Set(['+', '-', '*', '/', '//', '%', '^']);

function scalarInitializer(e:Expression | undefined, remaining = 7):boolean {
  if (!e || remaining < 0) return false;
  if (e.kind === 'identifier') return true;
  if (e.kind === 'literal') return typeof e.value === 'number' || typeof e.value === 'boolean' || e.value === null;
  if (e.kind === 'paren') return scalarInitializer(e.expression, remaining - 1);
  if (e.kind === 'unary') return e.op === '-' && scalarInitializer(e.argument, remaining - 1);
  return e.kind === 'binary' && scalarMath.has(e.op) &&
    scalarInitializer(e.left, remaining - 1) && scalarInitializer(e.right, remaining - 1);
}

/** The default early pressure cutoff covers calls, table constructors and
 * loops with hidden register windows. A complete straight-line scalar function
 * has none of those windows. Retain its authored bindings if conservative
 * bounds independently fit both Luau's 200 locals and 255 registers. */
function canKeepScalarLocals(body:Block, locals:number, parameters:number):boolean {
  if (locals + parameters > 190 || body.statements.length > 480) return false;
  let proto: number | undefined;
  const slots = new Set<number>();
  for (const [i, s] of body.statements.entries()) {
    if (s.kind === 'local' && s.names.length === 1 && s.values.length === 1 &&
        s.definition?.debugName && scalarInitializer(s.values[0])) {
      // A reused physical slot can come from two originally disjoint
      // lifetimes. Keep the existing narrow form rather than extending both.
      if ((proto !== undefined && proto !== s.definition.prototypeId) || slots.has(s.definition.register)) return false;
      proto = s.definition.prototypeId;
      slots.add(s.definition.register);
    } else if (s.kind === 'assign' && s.targets.length === 1 && s.targets[0]?.kind === 'identifier' &&
               s.values.length === 1 && scalarInitializer(s.values[0])) {
      // Keeping this unchanged doesn't drop, move, or duplicate the write.
    } else if (s.kind === 'return' && i === body.statements.length - 1 && s.values.length <= 12 &&
               s.values.every(v => scalarInitializer(v))) {
      // A bounded fixed return uses no implicit open call or vararg pack.
    } else return false;
  }
  return proto !== undefined && rewriteRegisterCount(analyzeBindings(body).bindings,body) + parameters <= 225;
}

function closeLifetimes(body: Block, fold: boolean, parameterCount?: number,
  site?:{ownerProtoId:number;pc:number},source?:LifetimeSource): void {
  // Binding/arity safety is mandatory when the uncollapsed form would exceed
  // Luau's local register budget, even with optional folding switched off.
  const pressure = body.statements.reduce((n, s) => n + (s.kind === 'local' ? s.names.length : s.kind === 'function-decl' && s.local ? 1 : 0), 0);
  if (pressure >= 128 && parameterCount !== undefined) {
    if (canKeepScalarLocals(body, pressure, parameterCount)) return;
    if (hasNativeScalarFrame(body,parameterCount,site,source) &&
        body.statements.every(s=> s.kind==='local' ? scalarInitializer(s.values[0]) :
          s.kind==='return' && s.values.every(value=>value.kind==='identifier')) &&
        rewriteRegisterCount(analyzeBindings(body).bindings,body)+parameterCount<=225) return;
  }
  if (pressure >= 128) {
    coalesceAdjacentResultAliases(body);
    foldAdjacentFirstOperands(body);
    coalesceScalarResultChains(body);
    releaseClosedIntegerLocals(body);
    releaseImmutableAliases(body);
    releasePrivateLiteralRows(body);
  }
  if (fold || pressure >= 128) {
    inlineArgumentLiterals(body);
    foldOrderedArguments(body);
    foldAdjacentCallees(body, pressure >= 128);
  }
  const count = body.statements.reduce((n, s) => n + (s.kind === 'local' ? s.names.length : s.kind === 'function-decl' && s.local ? 1 : 0), 0);
  if (count < 128) return;
  closeCompletedIntervals(body);
}

/** An immutable local is already live in this same lexical frame. Using
 * it directly avoids a second register for an inert copy, without moving
 * calls or losing the old value of a mutable reference cell. */
function releaseImmutableAliases(body:Block):void {
  const pressure=body.statements.reduce((n,s)=>n+(s.kind==='local'?s.names.length:
    s.kind==='function-decl'&&s.local?1:0),0);
  if(pressure<=190)return;
  const {bindings}=analyzeBindings(body);
  const byRead=new Map<Expression,LexicalBinding>(), spellings=new Map<string,number>();
  for(const binding of bindings) {
    spellings.set(binding.name,(spellings.get(binding.name)??0)+1);
    for(const ref of binding.reads)byRead.set(ref.node,binding);
  }
  const seen=identifierOccurrences(body);
  if(!seen)return;
  const candidates=new Map<Statement,{node:Expression;owner:LexicalBinding}>();
  for(const alias of bindings) {
    const s=alias.declaration;
    if(alias.scope!==body || s.kind!=='local' || s.names.length!==1 ||
      s.types?.[0]!==undefined || s.values.length!==1 || s.values[0]?.kind!=='identifier' ||
      alias.captured || alias.writes.length || alias.reads.length!==1)continue;
    const ref=alias.reads[0]!, initial=s.values[0];
    if(ref.scope!==body || ref.declarationRoot || seen.get(ref.node)!==1 || seen.get(initial)!==1)continue;
    const owner=byRead.get(initial);
    if(!owner || owner.scope!==body || owner.writes.length || spellings.get(owner.name)!==1 ||
      (owner.declaration.kind!=='local' && owner.declaration.kind!=='function-decl'))continue;
    candidates.set(s,{node:ref.node,owner});
  }
  // Retain sources in an alias chain. No replacement can name a declaration
  // that another replacement removed.
  const retained=new Set([...candidates.values()].map(p=>p.owner.declaration));
  const replacements=new Map<Expression,Expression>(), removed=new Set<Statement>();
  for(const [s,{node,owner}] of candidates) {
    if(retained.has(s))continue;
    replacements.set(node,{kind:'identifier',name:owner.name});
    removed.add(s);
  }
  if(removed.size)body.statements=replaceReferences(body.statements.filter(s=>!removed.has(s)),replacements);
}

/** Rebuild a large list constructor without keeping its private, literal
 * rows as simultaneously live temporaries. A row is still allocated once
 * and inserted into the same slot; no initializer observes another row,
 * a mutable cell, or an intervening call. */
function releasePrivateLiteralRows(body:Block):void {
  const pressure=body.statements.reduce((n,s)=>n+(s.kind==='local'?s.names.length:
    s.kind==='function-decl'&&s.local?1:0),0);
  if(pressure<=190)return;
  const {bindings}=analyzeBindings(body);
  const occurrences=identifierOccurrences(body);
  if(!occurrences)return;
  const positions=new Map(body.statements.map((statement,i)=>[statement,i]));
  const targets=new Map<Statement,Set<Expression>>();
  const replacements=new Map<Expression,Expression>(), removed=new Set<Statement>();
  for(const binding of bindings) {
    const s=binding.declaration;
    if(binding.scope!==body || s.kind!=='local' || s.names.length!==1 ||
      s.types?.[0]!==undefined || s.values.length!==1 || binding.captured ||
      binding.writes.length || binding.reads.length!==1)continue;
    const row=s.values[0];
    if(row?.kind!=='table' || row.fields.length>16 ||
      !row.fields.every(f=>f.key===undefined && f.name===undefined && f.value.kind==='literal'))continue;
    const read=binding.reads[0]!, dest=read.statement;
    if(read.scope!==body || read.declarationRoot || occurrences.get(read.node)!==1 ||
      dest.kind!=='local' || dest.names.length!==1 || dest.values.length!==1 ||
      dest.values[0]?.kind!=='table' || (positions.get(dest)??-1)<=(positions.get(s)??-1))continue;
    let fields=targets.get(dest);
    if(!fields) {
      fields=new Set(dest.values[0].fields.filter(f=>f.key===undefined && f.name===undefined).map(f=>f.value));
      targets.set(dest,fields);
    }
    if(!fields.has(read.node))continue;
    removed.add(s);replacements.set(read.node,row);
  }
  if(removed.size)body.statements=replaceReferences(body.statements.filter(s=>!removed.has(s)),replacements);
}

function identifierOccurrences(body:Block):Map<object,number>|undefined {
  const visits=new Map<object,number>();
  const pending:unknown[]=[body];
  let budget=500_000;
  while(pending.length){
    const node=pending.pop();
    if(!node||typeof node!=='object')continue;
    if(--budget<0)return;
    if((node as {kind?:string}).kind==='identifier')visits.set(node,(visits.get(node)??0)+1);
    // Walk each edge. Shared parents can use the same identifier node at
    // different lexical resolutions.
    for(const child of Object.values(node))if(child&&typeof child==='object')pending.push(child);
  }
  return visits;
}

/** Spill only values proved to be immutable exact integer constants, and
 * only in scopes that cannot keep all of their locals. A literal at a read
 * cannot invoke a metamethod, participate in a closure capture, change
 * result arity or move an effect across another operand. */
function releaseClosedIntegerLocals(body: Block):void {
  const pressure=body.statements.reduce((n,s)=>n+(s.kind==='local'?s.names.length:
    s.kind==='function-decl'&&s.local?1:0),0);
  if(pressure<=190)return;
  const replacements=new Map<object,object>(), removed=new Set<Statement>();
  const {bindings}=analyzeBindings(body);
  // A shared identifier node may occur at multiple resolutions. Reject all
  // substitutions involving that node, even when one binding is eligible.
  const visits=identifierOccurrences(body);
  if(!visits)return;
  for(const binding of bindings){
    const declaration=binding.declaration;
    if(binding.scope!==body||declaration.kind!=='local'||declaration.names.length!==1||
       declaration.values.length!==1||declaration.types?.[0]!==undefined||
       binding.captured||binding.writes.length||binding.reads.some(r=>r.declarationRoot||visits.get(r.node)!==1))continue;
    const value=exactInteger(declaration.values[0]!,12);
    if(value===undefined)continue;
    removed.add(declaration);
    for(const ref of binding.reads)replacements.set(ref.node,{kind:'literal',value});
  }
  if(!removed.size)return;
  body.statements=replaceReferences(body.statements.filter(s=>!removed.has(s)),replacements);
}

function exactInteger(e:Expression, remaining:number):number|undefined {
  if(remaining<=0)return;
  const bounded=(n:number)=>Number.isSafeInteger(n)&&!Object.is(n,-0)?n:undefined;
  if(e.kind==='literal')return typeof e.value==='number'?bounded(e.value):undefined;
  if(e.kind==='paren')return exactInteger(e.expression,remaining-1);
  if(e.kind==='unary'&&e.op==='-'){
    const value=exactInteger(e.argument,remaining-1);
    return value===undefined?undefined:bounded(-value);
  }
  if(e.kind!=='binary'||!['+','-','*','%'].includes(e.op))return;
  const a=exactInteger(e.left,remaining-1),b=exactInteger(e.right,remaining-1);
  if(a===undefined||b===undefined)return;
  if(e.op==='+')return bounded(a+b);
  if(e.op==='-')return bounded(a-b);
  if(e.op==='*')return bounded(a*b);
  // Here Luau floor-mod and JS remainder agree. The operand bound keeps
  // the integer quotient distinguishable from its closest noninteger.
  if(a>=0&&b>0&&a<=2**40&&b<=2**40)return a%b;
}

/** A scalar result chain can keep using one lexical slot. The previous
 * value's only use is the next initializer; the overwrite occurs after that
 * initializer has evaluated exactly where it did before. This breaks spans of
 * overlapping lifetimes without nesting every expression or moving any effect. */
function coalesceScalarResultChains(body: Block): void {
  const {bindings} = analyzeBindings(body);
  const positions = new Map(body.statements.map((statement, index) => [statement, index]));
  const spellings = new Map<string, number>();
  for (const binding of bindings) spellings.set(binding.name, (spellings.get(binding.name) ?? 0) + 1);
  const byDeclaration = new Map<Statement, LexicalBinding>();
  const byRead = new Map<Expression, LexicalBinding>();
  for (const binding of bindings) {
    const declaration = binding.declaration;
    if (binding.scope !== body || declaration.kind !== 'local' || declaration.names.length !== 1 ||
        declaration.values.length !== 1 || declaration.types?.[0] !== undefined || binding.captured ||
        binding.writes.length || binding.reads.length !== 1 || binding.reads[0]!.scope !== body ||
        binding.reads[0]!.declarationRoot || spellings.get(binding.name) !== 1) continue;
    byDeclaration.set(declaration, binding);
    byRead.set(binding.reads[0]!.node, binding);
  }
  const slots = new Map<LexicalBinding, string>();
  const assignments = new Map<Statement, Statement>();
  for (const declaration of body.statements) {
    if (declaration.kind !== 'local') continue;
    const current = byDeclaration.get(declaration);
    const expression = declaration.values[0];
    // Remain in scalar context and reject logical operators, where a future
    // extension must account for conditional operand consumption separately.
    if (!current || expression?.kind !== 'binary' || expression.op === 'and' || expression.op === 'or') continue;
    const previous = byRead.get(expression.left);
    if (!previous || previous.reads[0]!.statement !== declaration ||
        !(positions.get(previous.declaration as Statement)! < positions.get(declaration)!)) continue;
    // The retained local's initializer must not bear an observable function
    // name or rely on Luau's open-result semantics.
    const firstValue = (previous.declaration as Extract<Statement, {kind:'local'}>).values[0]!;
    if (firstValue.kind !== 'binary' || firstValue.op === 'and' || firstValue.op === 'or') continue;
    const name = slots.get(previous) ?? previous.name;
    slots.set(current, name);
    assignments.set(declaration, {kind: 'assign', targets: [{kind: 'identifier', name}], values: declaration.values});
  }
  if (!assignments.size) return;
  for (const [binding, name] of slots) {
    // The retained spelling is unique even inside nested blocks. Its new
    // references cannot resolve to any other local or parameter.
    binding.reads[0]!.node.name = name;
  }
  body.statements = body.statements.map(statement => assignments.get(statement) ?? statement);
}

function closeCompletedIntervals(body: Block): void {
  // Map every nested reference's owning statement back to this block. A closure
  // body belongs to its creation statement, while later writes keep its cell live.
  const owners = new Map<object, number>();
  const index = (node: unknown, owner: number): void => {
    if (!node || typeof node !== 'object') return;
    owners.set(node, owner);
    Object.values(node).forEach(child => index(child, owner));
  };
  body.statements.forEach((s, i) => index(s, i));
  const lastUse = new Map<number, number>();
  for (const binding of analyzeBindings(body).bindings) {
    if (binding.scope !== body) continue;
    const start = owners.get(binding.declaration);
    if (start === undefined) continue;
    let end = lastUse.get(start) ?? start;
    for (const use of [...binding.reads, ...binding.writes]) end = Math.max(end, owners.get(use.statement) ?? body.statements.length - 1);
    lastUse.set(start, end);
  }
  const finalDeclaration = Math.max(...lastUse.keys());
  const result: Statement[] = [];
  for (let i = 0; i < body.statements.length; i++) {
    let end = lastUse.get(i);
    if (end !== undefined) {
      // Bound work and avoid replacing one oversized scope with another. If a
      // declaration crosses this window, leave it at its existing lexical owner.
      const ceiling = i + 128;
      for (let j = i; j <= end && end < ceiling; j++) end = Math.max(end, lastUse.get(j) ?? j);
      // Closing a scope only frees space for subsequent declarations. Do not
      // wrap the final use region: an extra lexical boundary there prevents
      // Luau from reusing dead parent registers for a wide call/return pack.
      if (end < ceiling && end < finalDeclaration) {
        const nested = block(body.statements.slice(i, end + 1));
        // The generated scope still shares the local budget of its parents.
        // Close its completed inner lifetimes too, even when this region by
        // itself has fewer than the entry threshold. Each region is a strict
        // subset; initializer order and escaping bindings stay unchanged.
        closeCompletedIntervals(nested);
        result.push({kind: 'do', body: nested, generatedLifetimeScope: true});
        i = end;
        continue;
      }
    }
    result.push(body.statements[i]!);
  }
  body.statements = result;
}

/** A scalar local immediately consumed as the first operand can keep its
 * original evaluation position without a separate lexical register. This also
 * covers operators that may throw or invoke metamethods: no other operand or
 * statement runs between the initializer and that first evaluation. Calls in
 * an operator operand stay scalar; captured or rewritten cells remain locals. */
function foldAdjacentFirstOperands(body: Block): void {
  const declarations = new Map(analyzeBindings(body).bindings.map(binding => [binding.declaration, binding]));
  for (let i = 0; i + 1 < body.statements.length; i++) {
    const declaration = body.statements[i]!, consumer = body.statements[i + 1]!;
    if (declaration.kind !== 'local' || declaration.names.length !== 1 || declaration.values.length !== 1 ||
        !['binary', 'unary', 'call', 'method-call', 'property', 'index'].includes(declaration.values[0]!.kind) ||
        consumer.kind !== 'local' || consumer.names.length !== 1 || consumer.values.length !== 1) continue;
    const binding = declarations.get(declaration);
    if (!binding || binding.scope !== body || binding.captured || binding.writes.length || binding.reads.length !== 1) continue;
    const value = consumer.values[0]!, read = binding.reads[0]!.node;
    if (value.kind === 'binary' && value.left === read) value.left = declaration.values[0]!;
    else if (value.kind === 'unary' && value.argument === read) value.argument = declaration.values[0]!;
    else continue;
    body.statements.splice(i, 1);
    i--;
  }
}

/** A fixed call tuple can acquire debug-name copies after reconstruction. If a
 * slot is read only by the immediately following local copy, let that slot
 * declare the destination directly. The destination's reads, writes and captures
 * keep their own cell; the unobserved source cell disappears. No initializer
 * moves, and the tuple keeps every result slot, including nil holes and its tail.
 * Restricting this to adjacency avoids extending a name over intervening code. */
function coalesceAdjacentResultAliases(body: Block): void {
  const sourceByRead = new Map<Expression, LexicalBinding>();
  for (const binding of analyzeBindings(body).bindings) {
    for (const reference of binding.reads) sourceByRead.set(reference.node, binding);
  }
  for (let index = 1; index < body.statements.length; index++) {
    const sourceDeclaration = body.statements[index - 1]!, alias = body.statements[index]!;
    if (sourceDeclaration.kind !== 'local' || sourceDeclaration.names.length < 2 || sourceDeclaration.values.length !== 1 ||
        !['call', 'method-call'].includes(sourceDeclaration.values[0]!.kind) ||
        alias.kind !== 'local' || alias.names.length !== 1 || alias.values.length !== 1 || alias.values[0]!.kind !== 'identifier') continue;
    const source = sourceByRead.get(alias.values[0]!);
    const slot = source?.declarationIndex;
    if (!source || source.scope !== body || source.declaration !== sourceDeclaration ||
        source.captured || source.writes.length || source.reads.length !== 1 || slot === undefined ||
        sourceDeclaration.names[slot] !== source.name || sourceDeclaration.names.includes(alias.names[0]!)) continue;
    sourceDeclaration.names[slot] = alias.names[0]!;
    if (alias.types?.[0] !== undefined) {
      sourceDeclaration.types ??= [];
      sourceDeclaration.types[slot] = alias.types[0];
    }
    body.statements.splice(index, 1);
    index--;
  }
}

/** A call's argument slots are already ordered. Fuse only a consecutive chain
 * of single-use locals in that same order. A stable lexical callee and inert
 * preceding arguments are required, so no lookup/effect crosses a call. */
function foldOrderedArguments(body: Block): void {
  const {bindings} = analyzeBindings(body);
  const resolved = new Map<Expression, LexicalBinding>();
  const declarations = new Map<Statement, LexicalBinding>();
  for (const binding of bindings) {
    if (binding.declaration.kind === 'local') declarations.set(binding.declaration, binding);
    for (const reference of binding.reads) resolved.set(reference.node, binding);
  }
  const stable = (expression: Expression): boolean => expression.kind === 'literal' ||
    (expression.kind === 'identifier' && resolved.has(expression) && !resolved.get(expression)!.writes.length);
  for (let i = 1; i < body.statements.length; i++) {
    const consumer = body.statements[i]!;
    const call = statementCall(consumer);
    // A named single return (especially a module) carries useful source identity.
    const values = call?.args ?? (consumer.kind === 'return' && consumer.values.length > 1 ? consumer.values : undefined);
    if (!values || (call && !stable(call.callee))) continue;
    const selected = new Map<number, Expression>();
    let cursor = i - 1, nextIndex = values.length;
    for (; cursor >= 0; cursor--) {
      const declaration = body.statements[cursor]!;
      const binding = declarations.get(declaration);
      if (declaration.kind !== 'local' || declaration.names.length !== 1 || declaration.values.length !== 1 ||
          !binding || binding.captured || binding.writes.length || binding.reads.length !== 1) break;
      const index = values.indexOf(binding.reads[0]!.node);
      if (index < 0 || index >= nextIndex) break;
      selected.set(index, declaration.values[0]!);
      nextIndex = index;
    }
    if (!selected.size) continue;
    const last = Math.max(...selected.keys());
    if (values.slice(0, last).some((value, index) => !selected.has(index) && !stable(value))) continue;
    // A callee cannot be one of the locals being removed (its only read would
    // then be the callee rather than an argument). Preserve fixed result arity.
    for (const [index, value] of selected) values[index] = index === values.length - 1 &&
      ['call', 'method-call', 'vararg'].includes(value.kind) ? {kind: 'paren', expression: value} : value;
    const removed = i - cursor - 1;
    body.statements.splice(cursor + 1, removed);
    i -= removed;
  }
}

/** Undo a callee snapshot when its call is now immediately adjacent. This
 * restores a direct call without moving the lookup across any argument effect. */
function foldAdjacentCallees(body: Block, mustReducePressure: boolean): void {
  const {bindings} = analyzeBindings(body);
  const declarations = new Map(bindings.map(binding => [binding.declaration, binding]));
  for (let i = 0; i + 1 < body.statements.length; i++) {
    const declaration = body.statements[i]!, consumer = body.statements[i + 1]!;
    if (declaration.kind !== 'local' || declaration.names.length !== 1 || declaration.values.length !== 1) continue;
    // A named binding consumed by the terminal call can be preserved without
    // lengthening its lifetime past any later statement. Do not undo pressure
    // compaction or interfere with nonterminal argument/record recovery.
    if (!mustReducePressure && consumer.kind === 'return' &&
      declaration.definition?.debugName === declaration.names[0]) continue;
    const binding = declarations.get(declaration);
    if (!binding || binding.captured || binding.writes.length || binding.reads.length !== 1) continue;
    const value = statementCall(consumer);
    if (!value || value.callee !== binding.reads[0]!.node) continue;
    value.callee = declaration.values[0]!;
    body.statements.splice(i, 1);
    i--;
  }
}

/** Literal-only argument setup cannot observe effects. Substituting resolved
 * single-use reads removes barriers between an ordered argument chain and its
 * consumer without moving calls or capturing a same-spelled binding. */
function inlineArgumentLiterals(body: Block): void {
  const replacements = new Map<object, object>(), removed = new Set<Statement>();
  for (const binding of analyzeBindings(body).bindings) {
    const declaration = binding.declaration;
    if (binding.scope !== body || declaration.kind !== 'local' || declaration.names.length !== 1 ||
        declaration.values.length !== 1 || declaration.values[0]!.kind !== 'literal' ||
        binding.captured || binding.writes.length || binding.reads.length !== 1) continue;
    const read = binding.reads[0]!;
    // Limit this to call setup, preserving literals used as other source-level
    // variables (including return values and constructor fields).
    if (read.statement.kind !== 'expression-stmt' || read.statement.expression.kind !== 'call') continue;
    replacements.set(read.node, declaration.values[0]!);
    removed.add(declaration);
  }
  if (removed.size) body.statements = replaceReferences(body.statements.filter(statement => !removed.has(statement)), replacements);
}

function statementCall(statement: Statement): Extract<Expression, {kind: 'call'}> | undefined {
  let value = statement.kind === 'expression-stmt' ? statement.expression :
    (statement.kind === 'local' || statement.kind === 'return' ||
      (statement.kind === 'assign' && statement.targets.every(target => target.kind === 'identifier'))) &&
      statement.values.length === 1 ? statement.values[0] : undefined;
  while (value?.kind === 'paren') value = value.expression;
  return value?.kind === 'call' ? value : undefined;
}
