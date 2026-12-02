import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import {block,type Block,type CallExpression,type Expression,type FunctionDeclaration,type LocalDeclaration,type Statement} from "../ast/Ast.js";

import {NameAllocator} from "../reconstruct/Naming.js";
import {rewriteRegisterCount} from "../reconstruct/RegisterBudget.js";

export interface CallBoundaryPresentation {
  grouped: ReadonlySet<CallExpression>;
  direct: ReadonlySet<CallExpression>;
  nativeOpenLiteral: ReadonlySet<CallExpression>;
  indexed: ReadonlySet<CallExpression>;
  splitDeclarations: ReadonlySet<FunctionDeclaration>;
  splitLocals: ReadonlySet<LocalDeclaration>;
  aliases: ReadonlyMap<CallExpression,string>;
  aliasBefore: ReadonlyMap<Statement,readonly {name:string;source:string}[]>;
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
export function analyzeCallBoundaries(body: Block, recoverAliases=true, protectNativeCalls=true): CallBoundaryPresentation {
  const calls: CallExpression[] = [];
  let hasEnvironmentAccess=false;
  const pending: unknown[] = protectNativeCalls?[body]:[];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    const node = value as {kind?: string};
    // An environment method imported through a member or its computed key
    // can be observed even when no global identifier names the operation.
    const operand=value as Expression;
    const member=operand.kind==="property"?operand.name:operand.kind==="index"&&operand.key.kind==="literal"?operand.key.value:undefined;
    if(member==="getfenv"||member==="setfenv")hasEnvironmentAccess=true;
    if (node.kind === "call") {
      const call = value as CallExpression;
      if (call.preserveBoundary && !call.inlineForIdentity) calls.push(call);
    }
    pending.push(...Object.values(value));
  }
  const grouped = new Set<CallExpression>(),indexed=new Set<CallExpression>();
  const splitDeclarations=new Set<FunctionDeclaration>(),splitLocals=new Set<LocalDeclaration>();
  const aliases=new Map<CallExpression,string>();
  const aliasBefore=new Map<Statement,{name:string;source:string}[]>();
  const nativeOpenLiteral=new Set<CallExpression>();
  if (!calls.length) return {grouped, direct: new Set(),nativeOpenLiteral,indexed,splitDeclarations,splitLocals,aliases,aliasBefore};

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
  // Open-result contexts cannot use Luau Compiler.cpp's literal inliner.
  // getBuiltin cannot reinterpret a function declaration/initializer, even
  // through a genuine immutable alias. Still require final printer context:
  // a source edit can have scalar-adjusted an originally open result.
  // The compiler can scalarize a syntactic tail call to a known
  // one-result function even at O2 open pack sites. Any explicit fixed
  // exit with arity other than one defeats ReturnVisitor::returnsOne;
  // the compiler inspects every statement branch of this function and
  // never follows expressions into a different prototype's returns.
  const wideCache=new WeakMap<Block,boolean>();
  function dynamicOpenCallee(expression:Expression,seen:Set<LexicalBinding>):boolean{
    const v=ungroup(expression);
    // Luau's two static resolvers cannot chase an indexed expression
    // or a value supplied by a call. A mutable lexical cell is likewise
    // not a constant initializer, even though its current value may be.
    if(v.kind==="index"||v.kind==="call"||v.kind==="method-call")return true;
    if(v.kind!=="identifier")return false;
    const slot=references.get(v);
    if(!slot)return slot===undefined&&v.name!=="require"&&globalWrites.has(v.name);
    if(seen.has(slot)||seen.size>=20)return false;
    const decl=slot.declaration;
    if(slot.writes.length||decl.kind==="numeric-for"||decl.kind==="generic-for")return true;
    if((decl.kind==="function-expr"||decl.kind==="function-decl")&&slot.scope===decl.body)return true;
    const value=initializer(slot);
    return !!value&&dynamicOpenCallee(value,new Set(seen).add(slot));
  }
  function hasWideExit(body:Block):boolean{
    const memo=wideCache.get(body);
    if(memo!==undefined)return memo;
    const pending:Block[]=[body];
    let wide=false, budget=4096;
    while(pending.length&&!wide&&budget>0){
      const block=pending.pop()!;
      for(const row of block.statements){
        if(--budget<0)break;
        switch(row.kind){
          case "return": {
            const value=row.values[0];
            if(row.values.length!==1||value?.kind==="vararg"||
               value?.kind==="call"&&value.nativeOpenResults&&dynamicOpenCallee(value.callee,new Set()))wide=true;
            break;
          }
          case "if":
            pending.push(row.consequent,...row.branches.map(a=>a.body));
            if(row.alternate)pending.push(row.alternate);
            break;
          case "do":case "while":case "repeat":case "numeric-for":case "generic-for":
            pending.push(row.body);
            break;
        }
        if(wide)break;
      }
    }
    wideCache.set(body,wide);
    return wide;
  }
  function literalTarget(expression:Expression,seen:Set<LexicalBinding>):boolean {
    const e=ungroup(expression);
    if(e.kind==="function-expr")return hasWideExit(e.body);
    if(e.kind!=="identifier")return false;
    const b=references.get(e);
    if(!b||b.writes.length||seen.has(b)||seen.size>=32)return false;
    if(b.declaration.kind==="function-decl")
      return b.declaration.local&&b.scope!==b.declaration.body&&hasWideExit(b.declaration.body);
    const init=initializer(b);
    return !!init&&literalTarget(init,new Set(seen).add(b));
  }
  for(const call of calls)
    if(call.nativeOpenResults&&call.evaluation&&call.callee.kind==="identifier"&&literalTarget(call.callee,new Set()))
      nativeOpenLiteral.add(call);
  const direct = new Set(calls.filter(call => ungroup(call.callee).kind === "identifier" && nonInlineableLiteral(call.callee, new Set())));
  // Both compiler resolvers stop at computed indexes and call results. They
  // also reject written locals. Immutable aliases may reach those values,
  // but fixed-arity parameters are deliberately not runtime proofs: when the
  // enclosing function is inlined, compileInlinedCall substitutes argument
  // initializers and analyzes its builtins again.
  const runtimeReceiver = (binding: LexicalBinding): boolean => {
    const decl = binding.declaration;
    return binding.writes.length !== 0 || decl.kind === "generic-for" || decl.kind === "numeric-for" ||
      ((decl.kind === "function-expr" || decl.kind === "function-decl") && binding.scope === decl.body &&
        (decl.isVararg || usesFunctionEnvironment || (decl.kind === "function-decl" && decl.name.includes(":"))));
  };
  // ValueTracking marks an assigned global Written for the whole chunk.
  // getBuiltin and canImport then reject that global, including library
  // fields. A bare require also has a separate compiler inlining check.
  const writtenGlobal = (id: Extract<Expression, {kind: "identifier"}>): boolean =>
    !references.has(id) && globalWrites.has(id.name);

  const runtimeTarget = (expression: Expression, seen: Set<LexicalBinding>): boolean => {
    expression = ungroup(expression);
    if(expression.kind==="index")return !(expression.key.kind==="literal"&&
      (expression.key.value==="getfenv"||expression.key.value==="setfenv"));
    if (expression.kind === "call" || expression.kind === "method-call") return true;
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
  // A distinct assigned local prevents native literal inlining. Move no
  // operation or read: the original initializer still runs once here and
  // every recorded use must be one of the calls requiring a strong fence.
  const use=new Map<Expression,CallExpression|null>();
  for(const call of calls)if(call.callee.kind==="identifier"&&!grouped.has(call)&&!direct.has(call))
    use.set(call.callee,use.has(call.callee)?null:call);
  for(const bind of bindings){
    const d=bind.declaration;
    if(bind.captured||bind.writes.length||bind.reads.length<2)continue;
    if(d.kind==="function-decl"){
      if(!d.local||bind.scope===d.body||d.name!==bind.name||/[.:]/.test(d.name))continue;
    }else if(d.kind==="local"){
      if(d.names.length!==1||d.values.length!==1||
         !["identifier","property","function-expr"].includes(ungroup(d.values[0]!).kind)||
         analyzeBindings(block([d])).globals.has(bind.name))continue;
    }else continue;
    const population=bind.reads.map(r=>!r.declarationRoot&&references.get(r.node)===bind?use.get(r.node):undefined);
    if(population.some(c=>!c)||new Set(population).size!==population.length)continue;
    if(d.kind==="local")splitLocals.add(d);else splitDeclarations.add(d);
    for(const call of population)direct.add(call!);
  }
  // A protected use may share an immutable function with an escaped or
  // captured use. Writing the original would change capture mode or inline
  // unrelated call sites. Instead copy the exact immutable cell into an
  // assigned local only in the lexical block that actually needs the fence.
  // The copy has no observers and no new closure captures it.
  if(recoverAliases&&!hasEnvironmentAccess&&!usesFunctionEnvironment){
    const names=new NameAllocator([...globals,...bindings.map(b=>b.name)]);
    const positions=new Map<Block,Map<Statement,number>>();
    const statementOwners=new Map<Statement,Block|null>();
    const roots=new Map<Block,Block>();
    const queue:Array<[unknown,Block]>=[[body,body]];
    while(queue.length){
      const [value,owner]=queue.pop()!;
      if(!value||typeof value!=="object")continue;
      const node=value as Statement|Expression|Block;
      if(node.kind==="function-decl"||node.kind==="function-expr"){
        queue.push([node.body,node.body]);continue;
      }
      if(node.kind==="block"){
        roots.set(node,owner);
        positions.set(node,new Map(node.statements.map((statement,index)=>[statement,index])));
        for(const statement of node.statements)
          statementOwners.set(statement,statementOwners.has(statement)?null:node);
      }
      for(const child of Object.values(value))queue.push([child,owner]);
    }
    // A sole statement value may already evaluate that protected callee
    // before every other lexical read. A new local snapshot then preserves
    // the original first upvalue occurrence even in a descendant activation.
    // Never move that first read ahead of another expression, a table target,
    // a lazy arm, or a composed receiver.
    function startsWithCall(row:Statement,call:CallExpression,activation:Block):boolean {
      const first=row.kind==="expression-stmt"?row.expression:
        row.kind==="local"&&row.values.length===1||row.kind==="return"&&row.values.length===1?row.values[0]:
        undefined;
      if(!first||ungroup(first)!==call||!call.evaluation)return false;
      if(call.evaluation.operandPcs[0]===undefined)return false;
      // Recompilation can stage a captured argument before a MOVE even
      // when today's raw PC order happens to be favorable. Before the
      // callee's first read, only arguments owned by this activation can
      // rule out a reordered first capture. Keep the established negative
      // contract for earlier captures of separately referenced callbacks.
      return call.args.every(arg=>{
        const e=ungroup(arg);
        if(e.kind==="literal")return true;
        if(e.kind!=="identifier")return false;
        const bind=references.get(e);
        return !!bind&&roots.get(bind.scope)===activation;
      });
    }
    const budgets=new Map<Block,number>();
    const small=(root:Block)=>{
      if(!budgets.has(root))budgets.set(root,rewriteRegisterCount(analyzeBindings(root).bindings,root));
      return budgets.get(root)!;
    };
    for(const bind of bindings){
      if(bind.writes.length||bind.reads.length<3)continue;
      const d=bind.declaration;
      if(d.kind==="function-decl"){
        if(!d.local||bind.scope===d.body||d.name!==bind.name||/[.:]/.test(d.name))continue;
      }else if(d.kind==="local"){
        const init=d.values[bind.declarationIndex??-1];
        if(!init||ungroup(init).kind!=="function-expr")continue;
      }else continue;
      const populations=new Map<Block,{call:CallExpression;statement:Statement;index:number}[]>();
      for(const ref of bind.reads){
        const call=use.get(ref.node),index=positions.get(ref.scope)?.get(ref.statement);
        if(!call?.evaluation||direct.has(call)||ref.declarationRoot||references.get(ref.node)!==bind||
           index===undefined||statementOwners.get(ref.statement)!==ref.scope)continue;
        const population=populations.get(ref.scope)??[];
        population.push({call,statement:ref.statement,index});
        populations.set(ref.scope,population);
      }
      for(const [scope,population] of populations){
        if(population.length<3||new Set(population.map(e=>e.call)).size!==population.length)continue;
        const owner=roots.get(scope),originalOwner=roots.get(bind.scope);
        if(!owner||!originalOwner||small(owner)>=96)continue;
        const first=population.reduce((a,b)=>a.index<=b.index?a:b);
        // A descendant already captures this readonly value, but moving
        // its first upvalue occurrence earlier can reorder other captures.
        // Require an earlier read in the same frame, or stay in the owner.
        if(owner!==originalOwner&&!bind.reads.some(ref=>ref.scope===scope&&
           (positions.get(scope)?.get(ref.statement)??Infinity)<first.index)&&
           !startsWithCall(first.statement,first.call,owner))continue;
        budgets.set(owner,small(owner)+1);
        const name=names.reserve(bind.name+"Call");
        const entries=aliasBefore.get(first.statement)??[];
        entries.push({name,source:bind.name});aliasBefore.set(first.statement,entries);
        for(const {call} of population)aliases.set(call,name);
      }
    }
  }
  // The native compiler follows a known table's literal through a dotted
  // field but cannot turn a computed string-key call back into an inline
  // literal. Keep the native lookup before all its arguments.
  for(const call of calls)if(!hasEnvironmentAccess&&!usesFunctionEnvironment&&call.evaluation&&!grouped.has(call)&&!direct.has(call)&&call.callee.kind==="property"){
    const target=call.callee.object;
    if(target.kind==="identifier"&&references.get(target)&&call.callee.name!=="getfenv"&&call.callee.name!=="setfenv")
      indexed.add(call);
  }
  return {grouped,direct,nativeOpenLiteral,indexed,splitDeclarations,splitLocals,aliases,aliasBefore};
}

export function groupedCallBoundaries(body: Block): ReadonlySet<CallExpression> {
  return analyzeCallBoundaries(body).grouped;
}
