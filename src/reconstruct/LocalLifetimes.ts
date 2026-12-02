import {rewriteBlocks} from "../ast/AstWalk.js";
import {block, cloneAst, type Block, type Chunk, type Statement, type Expression} from '../ast/Ast.js';
import {analyzeBindings, replaceReferences, type LexicalBinding} from '../analysis/Bindings.js';

/** Close completed lexical lifetimes in large reconstructed blocks. Luau limits
 * active locals, even when most register values are no longer live. This final
 * pass fuses proven ordered argument temporaries, then encloses dependency-
 * closed intervals in do. Captures and writes count as uses; repeat conditions
 * retain body visibility. */
export function boundLocalLifetimes(ast: Chunk, options: {foldSingleUseTemps?: boolean;markPressureScopes?: boolean} = {}): Chunk {
  const result = cloneAst(ast);
  const visit = (node: unknown, repeatBody = false): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {node.forEach(value => visit(value)); return;}
    const record = node as Record<string, unknown>;
    for (const [key, child] of Object.entries(record)) visit(child, record.kind === 'repeat' && key === 'body');
    if (record.kind === 'block' && !repeatBody) closeLifetimes(node as Block, options.foldSingleUseTemps !== false, options.markPressureScopes);
  };
  visit(result);
  return result;
}

function closeLifetimes(body: Block, fold: boolean, markPressureScopes?: boolean): void {
  // Binding/arity safety is mandatory when the uncollapsed form would exceed
  // Luau's local register budget, even with optional folding switched off.
  const pressure = body.statements.reduce((n, s) => n + (s.kind === 'local' ? s.names.length : s.kind === 'function-decl' && s.local ? 1 : 0), 0);
  if(fold)foldNativeComparisons(body);
  if (pressure >= 128) {
    coalesceAdjacentResultAliases(body);
    foldAdjacentFirstOperands(body);
    coalesceScalarResultChains(body);
  }
  if (fold || pressure >= 128) {
    inlineArgumentLiterals(body);
    foldOrderedArguments(body);
    foldAdjacentCallees(body);
  }
  const count = body.statements.reduce((n, s) => n + (s.kind === 'local' ? s.names.length : s.kind === 'function-decl' && s.local ? 1 : 0), 0);
  if (count < 128) return;
  closeCompletedIntervals(body,markPressureScopes);
}

/** Fuse the witnessed eager first operand into the immediately following
 * comparison. A native scratch cell can be reused later: when its first
 * subsequent write is a direct local assignment, give that version its new
 * lexical lifetime rather than keeping the old evaluation in a local. */
function foldNativeComparisons(body:Block):void{
  const single=(s:Statement):Expression|undefined=>
    (s.kind==="local"&&s.names.length===1||s.kind==="assign"&&s.targets.length===1&&s.targets[0]?.kind==="identifier")&&s.values.length===1
      ?s.values[0]:undefined;
  if(!body.statements.some(s=>{const v=single(s);return v?.kind==="binary"&&v.nativeOrderedComparison;}))return;
  const bindings=new Map(analyzeBindings(body).bindings.map(b=>[b.declaration,b]));
  const indices=new Map(body.statements.map((s,i)=>[s,i])),removed=new Set<Statement>(),redeclared=new Map<Statement,string>();
  for(let i=0;i+1<body.statements.length;i++){
    const a=body.statements[i]!,s=body.statements[i+1]!;
    if(a.kind!=="local"||a.names.length!==1||a.values.length!==1||!a.definition||
       a.definition.debugName||a.debugDeclaration)continue;
    const e=single(s),binding=bindings.get(a),lhs=a.values[0]!;
    if(e?.kind!=="binary"||!e.nativeOrderedComparison||!binding||binding.scope!==body||binding.captured||
       !binding.reads.some(ref=>ref.statement===s&&ref.node===e.left)||
       (lhs.kind!=="call"&&lhs.kind!=="method-call")||lhs.open)continue;
    if(binding.writes.length){
      const first=binding.writes[0]!,position=indices.get(first.statement);
      if(position===undefined||position<=i+1||first.scope!==body||first.declarationRoot||redeclared.has(first.statement)||
         first.statement.kind!=="assign"||first.statement.targets.length!==1||first.statement.values.length!==1||
         first.statement.targets[0]!==first.node||
         binding.writes.some(ref=>ref.scope!==body||(indices.get(ref.statement)??-1)<position)||
         binding.reads.some(ref=>ref.node!==e.left&&(indices.get(ref.statement)??-1)<=position))continue;
      // No intervening nested reference can read the earlier version; the
      // first assignment's RHS still sees its original outer names.
      redeclared.set(first.statement,binding.name);
    }else if(binding.reads.length!==1)continue;
    e.left=lhs;removed.add(a);
  }
  if(removed.size)body.statements=body.statements.filter(s=>!removed.has(s)).map(s=>
    s.kind==="assign"&&redeclared.has(s)?{kind:"local",names:[redeclared.get(s)!],values:s.values}:s);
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

function closeCompletedIntervals(body: Block, markPressureScopes?: boolean): void {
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
        closeCompletedIntervals(nested,markPressureScopes);
        const scope:Statement={kind: 'do', body: nested,...(markPressureScopes?{registerPressure:true}: {})};
        result.push(scope);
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
function foldOrderedArguments(body: Block, late=false): boolean {
  let changed=false;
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
    let nested=false, cursor = i - 1, nextIndex = values.length;
    for (; cursor >= 0; cursor--) {
      const declaration = body.statements[cursor]!;
      const binding = declarations.get(declaration);
      if (declaration.kind !== 'local' || declaration.names.length !== 1 || declaration.values.length !== 1 ||
          !binding || binding.captured || binding.writes.length || binding.reads.length !== 1) break;
      const read=binding.reads[0]!.node;
      let index=values.indexOf(read), value=declaration.values[0]!;
      if(index===-1&&late&&declaration.definition&&!declaration.definition.debugName&&
         !("refCopy" in declaration.definition)&&!("preserveRefSnapshot" in declaration.definition)){
        for(let j=0;j<nextIndex;j++){
          if(firstOrderedOperand(values[j]!,read)){
            index=j;
            value=replaceReferences(values[j]!,new Map([[read,value]]));
            nested=true;
            break;
          }
        }
      }
      if (index < 0 || index >= nextIndex) break;
      selected.set(index, value);
      nextIndex = index;
    }
    if (!selected.size || late&&!nested) continue;
    const last = Math.max(...selected.keys());
    if (values.slice(0, last).some((value, index) => !selected.has(index) &&
       (!stable(value)||late&&value.kind==="identifier"&&resolved.get(value)?.captured))) continue;
    // A callee cannot be one of the locals being removed (its only read would
    // then be the callee rather than an argument). Preserve fixed result arity.
    for (const [index, value] of selected) values[index] = index === values.length - 1 &&
      ['call', 'method-call', 'vararg'].includes(value.kind) ? {kind: 'paren', expression: value} : value;
    const removed = i - cursor - 1;
    body.statements.splice(cursor + 1, removed);
    i -= removed;
    changed=true;
  }
  return changed;
}
function firstOrderedOperand(e:Expression,read:Expression,depth=0):boolean{
  if(e===read)return true;
  if(depth>=12)return false;
  if(e.kind==="paren")return firstOrderedOperand(e.expression,read,depth+1);
  if(e.kind==="binary")return e.op!==".."&&e.op!=="and"&&e.op!=="or"&&firstOrderedOperand(e.left,read,depth+1);
  if(e.kind==="unary")return firstOrderedOperand(e.argument,read,depth+1);
  if(e.kind==="property")return firstOrderedOperand(e.object,read,depth+1);
  if(e.kind==="index")return firstOrderedOperand(e.table,read,depth+1);
  return false;
}

/** Revisit one first eager operand after later source-order passes restore
 * adjacency. The enclosing callee and all earlier full arguments must
 * still be independent and stable. */
export function recoverLateOrderedOperands(ast:Chunk):Chunk{
  const exposed=(body:Block)=>body.statements.some((s,i)=>{
    const p=body.statements[i-1], owner=statementCall(s);
    if(!owner||p?.kind!=="local"||p.names.length!==1||p.values.length!==1||
       !p.definition||p.definition.debugName)return false;
    return owner.args.some(value=>{
      let e=value;
      for(let j=0;j<12;j++){
        if(e.kind==="identifier")return j>0&&e.name===p.names[0];
        if(e.kind==="paren")e=e.expression;
        else if(e.kind==="binary"&&e.op!==".."&&e.op!=="and"&&e.op!=="or")e=e.left;
        else if(e.kind==="unary")e=e.argument;
        else if(e.kind==="property")e=e.object;
        else if(e.kind==="index")e=e.table;
        else return false;
      }
      return false;
    });
  });
  let wanted=false;
  rewriteBlocks(ast.body,b=>{if(!wanted)wanted=exposed(b);return b;});
  if(!wanted)return ast;
  const copy=cloneAst(ast);
  let changed=false;
  const body=rewriteBlocks(copy.body,b=>{
    if(exposed(b)&&foldOrderedArguments(b,true)){
      foldAdjacentCallees(b);
      changed=true;
    }
    return b;
  });
  return changed?{...copy,body}:ast;
}

/** Undo a callee snapshot when its call is now immediately adjacent. This
 * restores a direct call without moving the lookup across any argument effect. */
function foldAdjacentCallees(body: Block): void {
  const {bindings} = analyzeBindings(body);
  const declarations = new Map(bindings.map(binding => [binding.declaration, binding]));
  for (let i = 0; i + 1 < body.statements.length; i++) {
    const declaration = body.statements[i]!, consumer = body.statements[i + 1]!;
    if (declaration.kind !== 'local' || declaration.names.length !== 1 || declaration.values.length !== 1) continue;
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
