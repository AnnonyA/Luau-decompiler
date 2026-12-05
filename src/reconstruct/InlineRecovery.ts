import type {Block, Chunk, Expression, Statement} from '../ast/Ast.js';
import {cloneAst,ident} from '../ast/Ast.js';
import {analyzeBindings, replaceReferences, type LexicalBinding} from '../analysis/Bindings.js';
import {lineAt, type BytecodeModule} from '../decode/Prototype.js';
import {Opcode} from '../decode/Opcode.js';
import {canonicalWrites, tableStore} from './InlineWrites.js';
import {numericStateBindings} from './NumericState.js';
import {closedCellUpdate, closedNumericFormals} from './ClosedNumericFormals.js';
import {recoverNativeClosedGuards} from './NativeClosedGuardRecovery.js';
import {recoverNativeLinkedSearch} from './NativeLinkedSearchRecovery.js';
import {recoverNativePrivateScans} from './NativePrivateScanRecovery.js';
import {recoverNativePrivateMethodGuard} from './NativePrivateMethodGuard.js';
import {recoverNativeCapturedArgumentPackets} from './NativeCapturedArgumentPackets.js';
import {NameAllocator} from './Naming.js';
import {rewriteRegisterCount} from './RegisterBudget.js';
import {nativePrimitiveSearchLines, recoverPrimitiveRegions} from './PrimitiveRegions.js';

const arithmetic = new Set(['+', '-', '*', '/', '//', '%', '^']);
const comparisons = new Set(['<', '<=', '>', '>=', '==', '~=']);
const reversedComparison = new Map([['<','>'],['>','<'],['<=','>='],['>=','<=']]);
const evidenceOpcodes = new Set([Opcode.ADD, Opcode.SUB, Opcode.MUL, Opcode.DIV, Opcode.IDIV, Opcode.MOD, Opcode.POW,
  Opcode.ADDK, Opcode.SUBK, Opcode.MULK, Opcode.DIVK, Opcode.IDIVK, Opcode.MODK, Opcode.POWK, Opcode.SUBRK,
  Opcode.DIVRK, Opcode.MINUS, Opcode.JUMPIFEQ, Opcode.JUMPIFNOTEQ, Opcode.JUMPIFLT, Opcode.JUMPIFLE,
  Opcode.JUMPIFNOTLT, Opcode.JUMPIFNOTLE, Opcode.JUMPXEQKN]);

/** Line overlap admits a candidate; it never proves that a rewrite is safe.
 * Stripped/ambiguous metadata simply leaves the original expression in place. */
export function inlineHelperLines(module: BytecodeModule): Set<number> {
  const owners = new Map<number, Set<number>>(), bodyLines = new Map<number, Set<number>>();
  const definitions = new Map<number, number>();
  for (const proto of module.prototypes) {
    // A chunk starts at line 1 too; it is not a competing local helper.
    if (proto.id !== module.mainProtoId)
      definitions.set(proto.lineDefined, (definitions.get(proto.lineDefined) ?? 0) + 1);
    if (!proto.lineInfo) continue;
    const lines = new Set<number>();
    for (const instruction of proto.instructions) {
      if (!evidenceOpcodes.has(instruction.opcode)) continue;
      const line = lineAt(proto, instruction.pc);
      if (line === undefined) continue;
      lines.add(line);
      let ids = owners.get(line);
      if (!ids) owners.set(line, ids = new Set());
      ids.add(proto.id);
    }
    bodyLines.set(proto.id, lines);
  }
  const result = new Set<number>();
  for (const proto of module.prototypes) {
    if (proto.id === module.mainProtoId || !proto.lineDefined || definitions.get(proto.lineDefined) !== 1) continue;
    if ([...(bodyLines.get(proto.id) ?? [])].some(line => owners.get(line)!.size > 1)) result.add(proto.lineDefined);
  }
  return result;
}

interface CallTarget {
  name: string;
  binding: LexicalBinding;
  parameters: Map<LexicalBinding, number>;
  count: number;
}
interface Target extends CallTarget {expression: Expression}
interface TupleTarget extends CallTarget {returns: Expression[]}
interface WriteTarget extends CallTarget {writes:Statement[];tableParameter?:number;singleResult?:LexicalBinding}
type Available = Map<string, Target | TupleTarget | WriteTarget>;
const unparen = (expression: Expression): Expression => {
  while (expression.kind === 'paren') expression = expression.expression;
  return expression;
};

/** Recover existing helpers from exact numeric expressions or private-table
 * write regions. Scalar operations must operate on proven primitive numbers:
 * moving an unknown value into a call could expose a different __add/debug.info
 * frame, eager evaluation, errors or multiple-return behavior. No algebraic
 * reassociation, calls or guessed argument inversions. Mutable numeric cells
 * are admitted only in ordered write regions with a whole-binding type proof;
 * they never become stable arguments or initializer substitutions. Table writes
 * additionally require a fresh, unescaped table and static valid keys. */
export function recoverInlineCalls(ast: Chunk, evidence: ReadonlySet<number>, recoveredHelpers?: Set<string>,
  native?: BytecodeModule): Chunk {
  const search=native && nativePrimitiveSearchLines(native);
  const primitiveEvidence=search?.size ? new Set([...evidence,...search]) : evidence;
  const regions=(value:Chunk)=> {
    const primitive=recoverPrimitiveRegions(value,primitiveEvidence,recoveredHelpers);
    if(!native)return primitive;
    const linked=recoverNativeLinkedSearch(recoverNativeClosedGuards(primitive,native,recoveredHelpers),native,recoveredHelpers);
    return recoverNativeCapturedArgumentPackets(recoverNativePrivateMethodGuard(recoverNativePrivateScans(linked,native,recoveredHelpers),native,recoveredHelpers),native);
  };
  if (!evidence.size) return regions(ast);
  const {bindings,globals} = analyzeBindings(ast.body);
  const names = new NameAllocator([...globals,...bindings.map(binding=>binding.name)]);
  const owners = new Map<object, LexicalBinding>(), declarations = new Map<object, LexicalBinding[]>();
  for (const binding of bindings) {
    for (const ref of [...binding.reads,...binding.writes]) owners.set(ref.node, binding);
    const list = declarations.get(binding.declaration) ?? [];
    list.push(binding); declarations.set(binding.declaration, list);
  }
  const numericBindings = new Map<LexicalBinding, boolean>();
  const numericValues = new Map<Expression, boolean>();
  let budget = 100_000;
  let tupleLocalCount = rewriteRegisterCount(bindings, ast.body);
  let tableEscapes: Set<LexicalBinding> | undefined;
  const privateTables=new Map<LexicalBinding,boolean>();
  function privateTable(e: Expression): boolean {
    if(e.kind!=='identifier' || --budget<0)return false;
    const binding=owners.get(e);
    if(!binding || binding.writes.length || binding.captured)return false;
    if(privateTables.has(binding))return privateTables.get(binding)!;
    const declaration=binding.declaration;
    if(declaration.kind!=='local' || declaration.values[binding.declarationIndex!]?.kind!=='table')return false;
    if(!tableEscapes) {
      tableEscapes=new Set();
      const pending:Array<[unknown,unknown]>=[[ast,undefined]];
      while(pending.length) {
        if(--budget<0)return false;
        const [node,parent]=pending.pop()!;
        if(!node || typeof node!=='object')continue;
        const value=node as Expression,container=parent as Expression | undefined;
        if(value.kind==='identifier') {
          const owner=owners.get(value);
          if(owner && !(container?.kind==='property' && container.object===node) &&
            !(container?.kind==='index' && container.table===node))tableEscapes.add(owner);
        }
        for(const child of Object.values(node))pending.push([child,node]);
      }
    }
    const result=budget>0 && !tableEscapes.has(binding);
    privateTables.set(binding,result);return result;
  }
  function numeric(expression: Expression, seen = new Set<LexicalBinding>()): boolean {
    if (--budget < 0) return false;
    const e = unparen(expression);
    const cached = numericValues.get(e);
    if (cached !== undefined) return cached;
    if (e.kind === 'literal') return typeof e.value === 'number';
    if (e.kind === 'unary' || e.kind === 'binary') {
      const result = e.kind === 'unary' ? e.op === '-' && numeric(e.argument, seen) :
        arithmetic.has(e.op) && numeric(e.left, seen) && numeric(e.right, seen);
      numericValues.set(e, result);
      return result;
    }
    if (e.kind !== 'identifier') return false;
    const binding = owners.get(e);
    if (!binding || binding.writes.length || seen.has(binding)) return false;
    if (numericBindings.has(binding)) return numericBindings.get(binding)!;
    const declaration = binding.declaration;
    seen.add(binding);
    const value = declaration.kind === 'local' ? declaration.values[binding.declarationIndex!] : undefined;
    // This fact is about the value *after* a local initializer has run.
    // Its guard can read a property or call out; the guard isn't substituted.
    // A fresh literal passed directly to generalized iteration cannot have
    // a user __iter, and each value in this fixed, homogeneous list is a
    // number. Do not infer anything from an iterator name or its annotation.
    const iterable = declaration.kind === 'generic-for' && declaration.iterators.length === 1
      ? unparen(declaration.iterators[0]!) : undefined;
    const literalIteratorValue = declaration.kind === 'generic-for' && binding.declarationIndex === 1 &&
      iterable?.kind === 'table' && iterable.fields.length > 0 &&
      iterable.fields.every(field => !field.name && !field.key &&
        field.value.kind === 'literal' && typeof field.value.value === 'number');
    const result = declaration.kind === 'numeric-for' || literalIteratorValue || !!value && numericResult(value, seen);
    seen.delete(binding); numericBindings.set(binding, result);
    return result;
  }
  function numericResult(expression: Expression, seen:Set<LexicalBinding>):boolean {
    if (--budget<0)return false;
    const e=unparen(expression);
    if(e.kind!=='if-expr')return numeric(e,seen);
    return numericResult(e.consequent,seen) && numericResult(e.alternate,seen) &&
      e.branches.every(branch=>numericResult(branch.value,seen));
  }
  let stateBindings:ReadonlySet<LexicalBinding>|undefined;
  const numericState=()=> {
    if(stateBindings)return stateBindings;
    const closed=closedNumericFormals(ast.body,declarations,owners,numeric,()=>--budget>=0);
    // Separately bound the optional call-site sweep. The live proof's
    // deliberately smaller scalar grammar cannot populate or poison the
    // established numeric caches if its own budget is exhausted.
    let entryBudget=Math.min(Math.floor(budget/2),60000);
    function entryOperand(e:Expression,depth=0):boolean {
      if(--entryBudget<0||depth>24)return false;
      if(e.kind==='literal')return typeof e.value==='number';
      if(e.kind==='paren')return entryOperand(e.expression,depth+1);
      if(e.kind==='unary')return e.op==='-'&&entryOperand(e.argument,depth+1);
      if(e.kind==='binary')return arithmetic.has(e.op)&&entryOperand(e.left,depth+1)&&entryOperand(e.right,depth+1);
      if(e.kind!=='identifier')return false;
      const b=owners.get(e),d=b?.declaration;
      if(!b||b.writes.length||!d)return false;
      if(d.kind==='numeric-for')return true;
      const init=d.kind==='local'?d.values[b.declarationIndex!]:undefined;
      return !!init&&entryOperand(init,depth+1);
    }
    const live=closedNumericFormals(ast.body,declarations,owners,entryOperand,()=>--entryBudget>=0,true);
    const formals=new Set([...closed,...live]);
    return stateBindings=numericStateBindings(bindings,owners,e=>{
      const value=unparen(e), owner=value.kind==='identifier'?owners.get(value):undefined;
      return !!owner && !owner.writes.length && formals.has(owner) || numeric(e);
    },()=>--budget>=0,formals,true);
  };
  function scalar(expression: Expression, parameters: Map<LexicalBinding, number>, state?:ReadonlySet<LexicalBinding>, plainText=false): 'number' | 'boolean' | 'string' | undefined {
    if (--budget < 0) return;
    const e = unparen(expression);
    if (e.kind === 'identifier') return parameters.has(owners.get(e)!) || state?.has(owners.get(e)!) || numeric(e) ? 'number' : undefined;
    if (e.kind === 'literal') return typeof e.value === 'number' ? 'number' : typeof e.value === 'boolean' ? 'boolean' : plainText && typeof e.value === 'string' ? 'string' : undefined;
    if (e.kind === 'unary') {
      const argument = scalar(e.argument, parameters,state,plainText);
      return e.op === '-' && argument === 'number' ? 'number' : e.op === 'not' && argument ? 'boolean' : undefined;
    }
    if (e.kind === 'if-expr') {
      if (!scalar(e.test, parameters,state,plainText)) return;
      const result = scalar(e.consequent, parameters,state,plainText);
      if (!result || scalar(e.alternate, parameters,state,plainText) !== result) return;
      for (const branch of e.branches)
        if (!scalar(branch.test, parameters,state,plainText) || scalar(branch.value, parameters,state,plainText) !== result) return;
      return result;
    }
    if (e.kind !== 'binary') return undefined;
    const left = scalar(e.left, parameters,state,plainText), right = scalar(e.right, parameters,state,plainText);
    if (left === 'number' && right === 'number') {
      if (arithmetic.has(e.op)) return 'number';
      if (comparisons.has(e.op)) return 'boolean';
    }
    return left === 'boolean' && right === 'boolean' && ['and','or','==','~='].includes(e.op) ? 'boolean' : undefined;
  }
  const sizes = new Map<Expression, number>();
  function size(expression: Expression): number {
    const e = unparen(expression), cached = sizes.get(e);
    if (cached !== undefined) return cached;
    const result = 1 + (e.kind === 'binary' ? size(e.left) + size(e.right) : e.kind === 'unary' ? size(e.argument) :
      e.kind === 'if-expr' ? size(e.test) + size(e.consequent) + size(e.alternate) +
        e.branches.reduce((n,b)=>n+size(b.test)+size(b.value),0) : 0);
    sizes.set(e, result); return result;
  }
  /** Build a proof-only return tree; leave the emitted helper body untouched.
   * Only primitive, immutable lets can be substituted, even if their value is
   * unused. Every path must return the same requested fixed arity. Loops, stores, calls, closures,
   * fallthrough and value packs deliberately have no template rule. */
  function returnPattern(body: Block, parameters: Map<LexicalBinding,number>, resultIndex=0, arity=1): Expression | undefined {
    let nodes = 128;
    type Locals = Map<LexicalBinding,Expression>;
    function value(expression: Expression, locals: Locals, depth: number): Expression | undefined {
      if (--nodes < 0 || --budget < 0 || depth > 32) return;
      const e = unparen(expression);
      if (e.kind === 'identifier') return locals.get(owners.get(e)!) ?? e;
      if (e.kind === 'literal') return e;
      if (e.kind === 'unary') {
        const argument=value(e.argument,locals,depth+1);
        return argument && {...e,argument};
      }
      if (e.kind === 'binary') {
        const left=value(e.left,locals,depth+1),right=value(e.right,locals,depth+1);
        return left && right && {...e,left,right};
      }
      if (e.kind === 'if-expr') {
        const test=value(e.test,locals,depth+1),consequent=value(e.consequent,locals,depth+1),alternate=value(e.alternate,locals,depth+1);
        const branches: typeof e.branches=[];
        for(const b of e.branches) {
          const test=value(b.test,locals,depth+1),result=value(b.value,locals,depth+1);
          if(!test || !result)return;
          branches.push({test,value:result});
        }
        return test && consequent && alternate && {...e,test,consequent,alternate,branches};
      }
    }
    function sequence(statements: Statement[], inherited: Locals, depth: number): Expression | undefined {
      if (--nodes < 0 || --budget < 0 || depth > 16) return;
      const locals=new Map(inherited);
      for(let i=0;i<statements.length;i++) {
        if (--nodes < 0 || --budget < 0) return;
        const s=statements[i]!;
        if(s.kind==='local' && s.names.length===1 && s.values.length===1) {
          const binding=declarations.get(s)?.[0],init=value(s.values[0]!,locals,0);
          if(!binding || binding.writes.length || !init || size(init)>128 || !scalar(init,parameters))return;
          locals.set(binding,init);continue;
        }
        if(s.kind==='return' && s.values.length===arity && i===statements.length-1)return value(s.values[resultIndex]!,locals,0);
        if(s.kind!=='if' || s.alternate && i!==statements.length-1)return;
        const test=value(s.test,locals,0),consequent=sequence(s.consequent.statements,locals,depth+1);
        const alternate=sequence(s.alternate?.statements ?? statements.slice(i+1),locals,depth+1);
        const branches: Extract<Expression,{kind:'if-expr'}>['branches']=[];
        for(const b of s.branches) {
          const test=value(b.test,locals,0),result=sequence(b.body.statements,locals,depth+1);
          if(!test || !result)return;
          branches.push({test,value:result});
        }
        return test && consequent && alternate ? {kind:'if-expr',test,consequent,branches,alternate} : undefined;
      }
    }
    return sequence(body.statements,new Map(),0);
  }
  function target(statement: Extract<Statement,{kind:'function-decl'}> | Extract<Expression,{kind:'function-expr'}>,
    initialized?:LexicalBinding): Target | TupleTarget | WriteTarget | undefined {
    if (statement.kind==='function-decl' && !statement.local || !statement.line || !evidence.has(statement.line) || statement.isVararg ||
        statement.params.length > 8) return;
    const declared = declarations.get(statement) ?? [];
    const binding = initialized ?? declared.find(b => b.scope !== statement.body);
    if (!binding || !initialized && binding.writes.length) return;
    const parameters = new Map(declared.filter(b=>b.scope === statement.body && b.declarationIndex !== undefined)
      .map(b=>[b,b.declarationIndex!]));
    if (parameters.size !== statement.params.length || [...parameters.keys()].some(b=>b.writes.length)) return;
    const expression = returnPattern(statement.body,parameters);
    const base={name:binding.name,binding,parameters,count:statement.params.length};
    if (statement.params.length && expression && size(expression)<=128 && size(expression)>=5 && scalar(expression,parameters,undefined,true))return {...base,expression};
    // A retained fixed tuple is a separate candidate: never substitute it into
    // a scalar slot and accidentally expand or discard additional results.
    const last=statement.body.statements.at(-1);
    if(statement.params.length && last?.kind==='return' && last.values.length>=2 && last.values.length<=4) {
      const returns=last.values.map((_,index)=>returnPattern(statement.body,parameters,index,last.values.length));
      if(returns.every((value):value is Expression=>!!value && !!scalar(value,parameters))) {
        const cost=returns.reduce((sum,value)=>sum+size(value),0);
        if(cost>=5 && cost<=128)return {...base,returns};
      }
    }
    const singleResult=!initialized && statement.kind==='function-decl'?closedCellUpdate(statement,owners):undefined;
    const writes=canonicalWrites(singleResult?statement.body.statements.slice(0,1):statement.body.statements,
      true,()=>--budget>=0);
    if(!writes)return;
    let tableParameter:number|undefined,stores=0;
    const values:Expression[]=[];
    function inspect(statements:Statement[]):boolean {
      for(const s of statements) {
        if(--budget<0)return false;
        if(s.kind==='assign') {
          const destination=s.targets[0]!;
          if(destination.kind==='identifier') {
            const owner=owners.get(destination);
            if(!owner || parameters.has(owner) || !owner.captured || owner.depth>=binding!.depth+1 || !numericState().has(owner))return false;
            stores++;values.push(s.values[0]!);continue;
          }
          const location=tableStore(s.targets[0]!);
          const index=location?.object.kind==='identifier' ? parameters.get(owners.get(location.object)!) : undefined;
          if(index===undefined || tableParameter!==undefined && index!==tableParameter)return false;
          tableParameter=index;stores++;values.push(s.values[0]!);
        } else if(s.kind==='if') {
          values.push(s.test,...s.branches.map(b=>b.test));
          if(!inspect(s.consequent.statements) || !s.branches.every(b=>inspect(b.body.statements)) || !inspect(s.alternate!.statements))return false;
        } else return false;
      }
      return true;
    }
    if(!inspect(writes) || (!singleResult && stores<2) || (singleResult && stores!==1))return;
    const numericParameters=new Map([...parameters].filter(([,index])=>index!==tableParameter));
    if(!values.every(e=>scalar(e,numericParameters,numericState())))return;
    return {...base,writes,tableParameter,singleResult};
  }
  // Bound candidate/unification work independently of attacker-controlled
  // names and line metadata. Exhaustion preserves all remaining expressions.
  function same(a: Expression, b: Expression): boolean {
    if (--budget < 0) return false;
    a = unparen(a); b = unparen(b);
    if (a.kind === 'identifier' && b.kind === 'identifier') return owners.get(a) === owners.get(b);
    if (a.kind === 'literal' && b.kind === 'literal') return Object.is(a.value, b.value);
    if (a.kind === 'unary' && b.kind === 'unary') return a.op === b.op && same(a.argument,b.argument);
    return a.kind === 'binary' && b.kind === 'binary' && a.op === b.op && same(a.left,b.left) && same(a.right,b.right);
  }
  function primitiveInput(e:Expression,candidate:CallTarget):boolean {
    if(numeric(e))return true;
    const value=unparen(e),owner=value.kind==='identifier'?owners.get(value):undefined;
    if(!('expression' in candidate)||!owner)return false;
    if(!owner.writes.length&&(owner.declaration.kind!=='local'||
       owner.declaration.values[owner.declarationIndex!]?.kind!=='identifier'))return false;
    return numericState().has(owner);
  }
  function match(pattern: Expression, value: Expression, candidate: CallTarget, args: Map<number,Expression>): boolean {
    if (--budget < 0) return false;
    const p = unparen(pattern), v = unparen(value);
    if (p.kind === 'identifier') {
      const index = candidate.parameters.get(owners.get(p)!);
      if (index === undefined) return v.kind==='identifier' && owners.get(p)===owners.get(v) &&
        (numeric(v) || 'writes' in candidate && numericState().has(owners.get(v)!));
      if (!primitiveInput(v,candidate)) return false;
      const prior = args.get(index);
      if (prior) return same(prior,v);
      args.set(index,v); return true;
    }
    // A reconstructed SSA let may keep a repeated arithmetic dependency in a
    // register. Follow only immutable primitive initializers, not textual names.
    if(v.kind==='identifier' && numeric(v)) {
      const binding=owners.get(v),declaration=binding?.declaration;
      if(declaration?.kind==='local') {
        const init=declaration.values[binding!.declarationIndex!];
        if(init && unparen(init).kind!=='if-expr')return match(p,init,candidate,args);
      }
    }
    if (p.kind === 'literal' && v.kind === 'literal') return Object.is(p.value,v.value);
    if (p.kind === 'unary' && v.kind === 'unary') return p.op === v.op && match(p.argument,v.argument,candidate,args);
    if(p.kind==='if-expr' && v.kind==='if-expr') {
      if(p.branches.length!==v.branches.length||
         (unparen(p.alternate).kind==='if-expr') !== (unparen(v.alternate).kind==='if-expr')) {
        // Equivalent Luau expression presentations: a lazy else containing
        // another if and an elseif. Only flatten the alternate, never
        // move the test or cross a consequent. Original leaf nodes keep
        // their lexical identity and evaluation position.
        const linear=(node:Extract<Expression,{kind:'if-expr'}>)=>{
          let alternate=node.alternate;
          if(node.branches.length>16)return;
          const branches=node.branches.slice();
          for(let depth=0;depth<8;depth++){
            if(--budget<0)return;
            const q=unparen(alternate);
            if(q.kind!=='if-expr')return {...node,branches,alternate};
            if(branches.length+q.branches.length>=16)return;
            branches.push({test:q.test,value:q.consequent},...q.branches);
            alternate=q.alternate;
          }
        };
        const a=linear(p),b=linear(v);
        return !!a&&!!b&&a.branches.length===b.branches.length&&match(a,b,candidate,args);
      }
      const forward=new Map(args);
      if(match(p.test,v.test,candidate,forward) && match(p.consequent,v.consequent,candidate,forward) &&
        p.branches.every((b,i)=>match(b.test,v.branches[i]!.test,candidate,forward) &&
          match(b.value,v.branches[i]!.value,candidate,forward)) && match(p.alternate,v.alternate,candidate,forward)) {
        for(const [index,value] of forward) args.set(index,value);
        return true;
      }
      if (p.branches.length || !('expression' in candidate)) return false;
      const left=unparen(p.test), right=unparen(v.test);
      const pt=left.kind==='unary'&&left.op==='not'?left.argument:undefined;
      const vt=right.kind==='unary'&&right.op==='not'?right.argument:undefined;
      if (!pt && !vt) return false;
      const swapped=new Map(args);
      // Float relational negation is not its complementary comparator:
      // NaN is unordered. Only accept an actual logical not on one test.
      if (match(pt??p.test,pt?v.test:vt!,candidate,swapped) &&
          match(p.consequent,v.alternate,candidate,swapped) && match(p.alternate,v.consequent,candidate,swapped)) {
        for(const [index,value] of swapped) args.set(index,value);
        return true;
      }
      return false;
    }
    if(p.kind!=='binary'||v.kind!=='binary')return false;
    if(p.op===v.op)return match(p.left,v.left,candidate,args)&&match(p.right,v.right,candidate,args);
    // A swap of primitive numeric operands preserves even NaN behavior;
    // never infer such symmetry on operations that can call a metamethod.
    return 'expression' in candidate && reversedComparison.get(p.op)===v.op &&
      primitiveInput(v.left,candidate)&&primitiveInput(v.right,candidate) &&
      match(p.left,v.right,candidate,args)&&match(p.right,v.left,candidate,args);
  }
  const replacements = new Map<object,object>();
  function continues(body: Block): boolean {
    return body.statements.some(s=>s.kind==='continue' || (s.kind==='do' && continues(s.body)) ||
      (s.kind==='if' && (continues(s.consequent) || s.branches.some(b=>continues(b.body)) || !!s.alternate && continues(s.alternate))));
  }
  type Visible = Map<string,LexicalBinding>;
  interface CaptureContext {depth:number}
  // Preserve the existing closure capture set. Adding a helper upvalue can
  // exceed Luau's limit; removing/replacing another cell can change closure
  // sharing and REF lifetime even when its current value happens to be equal.
  function freeBindings(root: unknown, depth: number): Set<LexicalBinding> | undefined {
    const result=new Set<LexicalBinding>(),pending:unknown[]=[root];
    if(!depth)return result;
    while(pending.length) {
      if(--budget<0)return;
      const node=pending.pop();
      if(!node || typeof node!=='object')continue;
      const owner=owners.get(node);
      if(owner && owner.depth<depth)result.add(owner);
      for(const value of Object.values(node))pending.push(value);
    }
    return result;
  }
  function preservesCaptures(before: unknown, args: Expression[], context: CaptureContext): boolean {
    const old=freeBindings(before,context.depth),next=freeBindings(args,context.depth);
    return !!old && !!next && old.size===next.size && [...old].every(binding=>next.has(binding));
  }
  // Initializer expansion can extract an old reference into a new scope. Its
  // spelling is usable only if the destination still resolves it to that owner.
  function visibleArguments(e: Expression, visible: Visible): boolean {
    if (--budget < 0) return false;
    e=unparen(e);
    if(e.kind==='identifier')return !!owners.get(e) && visible.get(e.name)===owners.get(e);
    if(e.kind==='literal')return true;
    if(e.kind==='unary')return visibleArguments(e.argument,visible);
    return e.kind==='binary' && visibleArguments(e.left,visible) && visibleArguments(e.right,visible);
  }
  function functionScope(node: Expression | Statement, visible: Visible, body: Block): Visible {
    const scope=new Map(visible);
    for(const binding of declarations.get(node) ?? [])
      if(binding.scope===body)scope.set(binding.name,binding);
    return scope;
  }
  function functionBody(node: Expression | Statement, body: Block, available: Available, visible: Visible, parent: CaptureContext): void {
    const depth=parent.depth+1,bindings=freeBindings(body,depth);
    if(!bindings)return;
    const scope=functionScope(node,visible,body);
    const inherited=new Map([...available].filter(([name,candidate])=>
      scope.get(name)===candidate.binding && bindings.has(candidate.binding)));
    walk(body,inherited,scope,{depth});
  }
  function expression(e: Expression, available: Available, visible: Visible, context: CaptureContext): void {
    if (budget <= 0) return;
    let selected: Expression | undefined, ambiguous=false;
    for (const candidate of available.values()) {
      if(!('expression' in candidate))continue;
      if (--budget < 0) return;
      const args = new Map<number,Expression>();
      if (match(candidate.expression,e,candidate,args) && args.size === candidate.count) {
        const ordered = Array.from({length:candidate.count},(_,i)=>args.get(i)!);
        if (size(e) >= 2 + ordered.reduce((n,arg)=>n+size(arg),0) + 2 && ordered.every(arg=>visibleArguments(arg,visible)) &&
            preservesCaptures(e,ordered,context)) {
          if(selected){ambiguous=true;break;}
          recoveredHelpers?.add(candidate.name);selected={kind:'call',callee:ident(candidate.name),args:cloneAst(ordered),open:false};
        }
      }
    }
    // Do not commit a first match if the remaining ambiguity scan ran out of fuel.
    if(budget<=0)return;
    if(selected && !ambiguous){replacements.set(e,selected);return;}
    const visit = (value: Expression) => expression(value,available,visible,context);
    switch(e.kind) {
      case 'binary': visit(e.left);visit(e.right);break;
      case 'unary': visit(e.argument);break;
      case 'paren': visit(e.expression);break;
      case 'call': visit(e.callee);e.args.forEach(visit);break;
      case 'method-call': visit(e.object);e.args.forEach(visit);break;
      case 'property': visit(e.object);break;
      case 'index': visit(e.table);visit(e.key);break;
      case 'table': e.fields.forEach(f=>{if(f.key)visit(f.key);visit(f.value);});break;
      case 'if-expr': visit(e.test);visit(e.consequent);e.branches.forEach(b=>{visit(b.test);visit(b.value);});visit(e.alternate);break;
      case 'interp': e.parts.forEach(p=>{if(typeof p.value!=='string')visit(p.value);});break;
      case 'function-expr': functionBody(e,e.body,available,visible,context);break;
    }
  }
  function matchWrites(pattern:Statement[], actual:Statement[], candidate:WriteTarget,args:Map<number,Expression>):boolean {
    if(pattern.length!==actual.length || --budget<0)return false;
    return pattern.every((p,i)=>{
      const v=actual[i]!;
      if(--budget<0)return false;
      if(p.kind==='assign' && v.kind==='assign') {
        const pt=p.targets[0]!,vt=v.targets[0]!;
        if(pt.kind==='identifier')return vt.kind==='identifier' && owners.get(pt)===owners.get(vt) &&
          match(p.values[0]!,v.values[0]!,candidate,args);
        const left=tableStore(p.targets[0]!),right=tableStore(v.targets[0]!);
        if(candidate.tableParameter===undefined || !left || !right || !Object.is(left.key,right.key) || !privateTable(right.object))return false;
        const prior=args.get(candidate.tableParameter);
        if(prior && !same(prior,right.object))return false;
        args.set(candidate.tableParameter,right.object);
        return match(p.values[0]!,v.values[0]!,candidate,args);
      }
      return p.kind==='if' && v.kind==='if' && p.branches.length===v.branches.length &&
        match(p.test,v.test,candidate,args) && matchWrites(p.consequent.statements,v.consequent.statements,candidate,args) &&
        p.branches.every((b,j)=>match(b.test,v.branches[j]!.test,candidate,args) && matchWrites(b.body.statements,v.branches[j]!.body.statements,candidate,args)) &&
        matchWrites(p.alternate!.statements,v.alternate!.statements,candidate,args);
    });
  }
  /** Move the closed counter's result straight into its immediately following
   * consumer only across inert reads of other lexical cells. A global lookup,
   * method/index, call, or earlier read of the written cell must stay after
   * the original update. The recovered result is closed even in last slot. */
  function consumeCell(next:Statement|undefined,cell:LexicalBinding,
    result:Extract<Expression,{kind:'call'}>):Statement|undefined {
    if(next?.kind!=='expression-stmt'||next.expression.kind!=='call')return;
    const consumer=next.expression, callee=unparen(consumer.callee);
    if(callee.kind!=='identifier')return;
    const calleeBinding=owners.get(callee);
    if(!calleeBinding||calleeBinding===cell)return;
    for(let i=0;i<consumer.args.length;i++){
      const arg=unparen(consumer.args[i]!);
      if(arg.kind==='literal')continue;
      const owner=arg.kind==='identifier'?owners.get(arg):undefined;
      if(!owner)return;
      if(owner!==cell)continue;
      const args=consumer.args.slice();
      args[i]=i===args.length-1?{kind:'paren',expression:result}:result;
      return {...next,expression:{...consumer,args,evaluation:undefined}};
    }
  }
  function region(statements:Statement[],start:number,available:Available,visible:Visible,context:CaptureContext):{count:number;call:Statement}|undefined {
    const targets=[...available.values()].filter((t):t is WriteTarget=>'writes' in t);
    if(!targets.length || budget<=0)return;
    let selected:{count:number;call:Statement}|undefined;
    for(let count=1;count<=8 && start+count<=statements.length;count++) {
      const pattern=canonicalWrites(statements.slice(start,start+count),false,()=>--budget>=0,s=>{
        if(s.kind!=='local')return false;
        const locals=declarations.get(s) ?? [];
        return locals.length===s.names.length && locals.every(b=>!b.reads.length && !b.writes.length && !b.captured) &&
          s.values.every(v=>!!scalar(v,new Map(),numericState()));
      });
      if(!pattern)break;
      for(const candidate of targets) {
        if(--budget<0)return;
        if(candidate.singleResult && count!==1)continue;
        const args=new Map<number,Expression>();
        if(!matchWrites(candidate.writes,pattern,candidate,args) || args.size!==candidate.count)continue;
        const ordered=Array.from({length:candidate.count},(_,i)=>args.get(i)!);
        if(!ordered.every(arg=>visibleArguments(arg,visible)) ||
            !preservesCaptures(statements.slice(start,start+count),ordered,context))continue;
        if(selected)return; // Refuse ambiguous helper or region boundaries.
        // Arguments expanded from earlier initializers have already passed the
        // destination binding proof. Detach them from replacements scheduled at
        // their old site: those calls can name helpers shadowed in this scope.
        const call:Extract<Expression,{kind:'call'}>={kind:'call',callee:ident(candidate.name),args:cloneAst(ordered),open:false};
        const consumed=candidate.singleResult && consumeCell(statements[start+count],candidate.singleResult,call);
        recoveredHelpers?.add(candidate.name);
        selected=consumed?{count:count+1,call:consumed}:{count,call:{kind:'expression-stmt',expression:call}};
      }
    }
    return budget>0 ? selected : undefined;
  }
  function tupleRegion(statements:Statement[], start:number, available:Available, visible:Visible, context:CaptureContext):
    {count:number;statements:Statement[];locals:LexicalBinding[]} | undefined {
    let selected:{count:number;candidate:TupleTarget;args:Expression[];slots:Array<{name:string;local?:LexicalBinding;type?:string}>}|undefined;
    for(const candidate of available.values()) {
      if(!('returns' in candidate) || --budget<0)continue;
      const actual:Expression[]=[],slots:Array<{name:string;local?:LexicalBinding;type?:string}>=[];
      let count=0;
      while(actual.length<candidate.returns.length) {
        if(--budget<0)return;
        const statement=statements[start+count];
        if(!statement || (statement.kind!=='local' && statement.kind!=='assign'))break;
        const targets=statement.kind==='local' ? statement.names : statement.targets.map(target=>target.kind==='identifier'?target.name:undefined);
        if(targets.length!==statement.values.length || !targets.length || targets.some(name=>!name))break;
        const locals=declarations.get(statement) ?? [];
        let valid=true;
        for(let index=0;index<targets.length;index++) {
          if(statement.kind==='assign' && !owners.has(statement.targets[index]!)){valid=false;break;}
          slots.push({name:targets[index]!,local:statement.kind==='local'?locals.find(binding=>binding.declarationIndex===index):undefined,
            type:statement.kind==='local'?statement.types?.[index]:undefined});
          actual.push(statement.values[index]!);
        }
        if(!valid)break;
        count++;
      }
      if(actual.length!==candidate.returns.length || slots.length!==actual.length ||
          new Set(slots.map(slot=>slot.name)).size!==slots.length)continue;
      // Reject partially accumulated invalid assignments and any consumed slot
      // whose declaration ownership could not be resolved.
      if(count===0 || statements.slice(start,start+count).reduce((n,s)=>n+(s.kind==='local'?s.names.length:s.kind==='assign'?s.targets.length:0),0)!==actual.length)continue;
      const args=new Map<number,Expression>();
      if(!candidate.returns.every((pattern,index)=>match(pattern,actual[index]!,candidate,args)) || args.size!==candidate.count)continue;
      const ordered=Array.from({length:candidate.count},(_,i)=>args.get(i)!);
      if(!ordered.every(arg=>visibleArguments(arg,visible)) ||
          !preservesCaptures(statements.slice(start,start+count),ordered,context))continue;
      if(selected)return; // No guessed winner between equally plausible helpers.
      selected={count,candidate,args:cloneAst(ordered),slots};
    }
    if(!selected || budget<=0)return;
    recoveredHelpers?.add(selected.candidate.name);const call:Expression={kind:'call',callee:ident(selected.candidate.name),args:selected.args,open:false};
    // Fixed primitive results have no intervening effects. Existing lexical
    // cells can be assigned together without creating new registers per call.
    if(selected.slots.every(slot=>!slot.local))return {count:selected.count,locals:[],statements:[{
      kind:'assign',targets:selected.slots.map(slot=>ident(slot.name)),values:[call],
    }]};
    const addedLocals=selected.slots.filter(slot=>!slot.local).length;
    // Repeat conditions share their body's scope, so lifetime cleanup cannot
    // always enclose these temps in a do block. Leave room for Luau's hidden
    // control registers; count the whole AST conservatively across scopes.
    if(addedLocals && tupleLocalCount+addedLocals>180)return;
    tupleLocalCount+=addedLocals;
    const resultNames=selected.slots.map(slot=>slot.local?slot.name:names.reserve('inlineResult'));
    const output:Statement[]=[{kind:'local',names:resultNames,values:[call],types:selected.slots.map(slot=>slot.type)}];
    selected.slots.forEach((slot,index)=>{
      if(!slot.local)output.push({kind:'assign',targets:[ident(slot.name)],values:[ident(resultNames[index]!)]});
    });
    return {count:selected.count,statements:output,locals:selected.slots.flatMap(slot=>slot.local?[slot.local]:[])};
  }
  function walk(body: Block, inherited: Available, inheritedVisible: Visible, context: CaptureContext): {available:Available;visible:Visible} {
    const available = new Map(inherited),visible=new Map(inheritedVisible);
    const visit = (e: Expression) => expression(e,available,visible,context);
    const nested = (b: Block, bindings: LexicalBinding[] = []) => {
      const scope = new Map(available),names=new Map(visible);
      for(const binding of bindings){scope.delete(binding.name);names.set(binding.name,binding);}
      return walk(b,scope,names,context);
    };
    const statements:Statement[]=[];
    let changed=false;
    for (let i=0;i<body.statements.length;i++) {
      const s=body.statements[i]!;
      const tuple=tupleRegion(body.statements,i,available,visible,context);
      if(tuple) {
        statements.push(...tuple.statements);i+=tuple.count-1;changed=true;
        for(const binding of tuple.locals){available.delete(binding.name);visible.set(binding.name,binding);}
        continue;
      }
      const recovered=region(body.statements,i,available,visible,context);
      if(recovered){statements.push(recovered.call);i+=recovered.count-1;changed=true;continue;}
      statements.push(s);
      switch(s.kind) {
        case 'function-decl': {
          for(const binding of declarations.get(s) ?? [])
            if(binding.scope!==s.body)visible.set(binding.name,binding);
          functionBody(s,s.body,available,visible,context);
          if (s.local) available.delete(s.name);
          const candidate = target(s);
          if (candidate) available.set(candidate.name,candidate);
          break;
        }
        case 'local':
          s.values.forEach(visit);s.names.forEach(name=>available.delete(name));
          for(const binding of declarations.get(s) ?? [])visible.set(binding.name,binding);
          break;
        case 'assign': {
          s.targets.forEach(visit);s.values.forEach(visit);
          if(s.targets.length!==1 || s.values.length!==1 || s.targets[0]!.kind!=='identifier' || s.values[0]!.kind!=='function-expr')break;
          const binding=owners.get(s.targets[0]!),d=binding?.declaration;
          // The reconstructed REF closure may have a forward local. Recover
          // only after its sole initialization, never through a mutable callee.
          if(!binding || d?.kind!=='local' || d.values.length || binding.writes.length!==1 || binding.writes[0]!.node!==s.targets[0])break;
          if(visible.get(binding.name)!==binding)break;
          const candidate=target(s.values[0]!,binding);
          if(candidate)available.set(candidate.name,candidate);
          break;
        }
        case 'compound-assign': visit(s.target);visit(s.value);break;
        case 'expression-stmt': visit(s.expression);break;
        case 'return': s.values.forEach(visit);break;
        case 'if': visit(s.test);nested(s.consequent);s.branches.forEach(b=>{visit(b.test);nested(b.body);});if(s.alternate)nested(s.alternate);break;
        case 'while': visit(s.test);nested(s.body);break;
        case 'repeat': {
          const tail = nested(s.body);
          // A continue reaches until without necessarily executing declarations
          // in this body. Nested-loop continues do not skip these declarations.
          if (continues(s.body)) for (const [name,candidate] of tail.available)
            if (available.get(name)!==candidate) tail.available.delete(name);
          expression(s.test,tail.available,tail.visible,context);break;
        }
        case 'numeric-for': visit(s.start);visit(s.stop);if(s.step)visit(s.step);nested(s.body,declarations.get(s));break;
        case 'generic-for': s.iterators.forEach(visit);nested(s.body,declarations.get(s));break;
        case 'do': nested(s.body);break;
      }
    }
    // Descendant expression/block rewrites are already known at this point.
    if(changed)replacements.set(body,replaceReferences({...body,statements},replacements));
    return {available,visible};
  }
  walk(ast.body,new Map(),new Map(),{depth:0});
  return regions(replacements.size ? replaceReferences(ast,replacements) : ast);
}
