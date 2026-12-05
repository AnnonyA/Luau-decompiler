import {analyzeBindings, replaceReferences, type LexicalBinding} from '../analysis/Bindings.js';
import {cloneAst, ident, type Block, type Chunk, type Expression, type Statement} from '../ast/Ast.js';
import {NameAllocator} from './Naming.js';
import {rewriteRegisterCount} from './RegisterBudget.js';
import {lineAt, type BytecodeModule} from '../decode/Prototype.js';
import {Opcode as Op} from '../decode/Opcode.js';

type FunctionDeclaration = Extract<Statement, {kind: 'function-decl'}>;
type Loop = Extract<Statement, {kind: 'while' | 'repeat' | 'numeric-for' | 'generic-for'}>;
interface Target {
  fn: FunctionDeclaration;
  binding: LexicalBinding;
  params: LexicalBinding[];
  prefix: Statement[];
  result?: LexicalBinding;
  returns: Expression[];
  provenArm?: {prefix:Statement[]; gate:LexicalBinding};
  fixedGate?: LexicalBinding;
}
interface Match {
  args: Map<LexicalBinding, Expression>;
  locals: Map<LexicalBinding, LexicalBinding>;
  reusedResult?: LexicalBinding;
  stagedArray?: LexicalBinding;
}
const NIL = 1, BOOLEAN = 2, NUMBER = 4, STRING = 8, ARRAY = 16, ROWS = 32, SCAN = 64;
interface RowCollection {fields: Map<string,number>; length:number}
interface RowProof {table:LexicalBinding; source:RowCollection; safeIndices:Set<LexicalBinding>}
interface ScanProof {table:LexicalBinding; index:LexicalBinding}
const arithmetic = new Set(['+', '-', '*', '/', '//', '%', '^']);
const ordering = new Set(['<', '<=', '>', '>=']);
const unparen = (value: Expression): Expression => {
  while (value.kind === 'paren') value = value.expression;
  return value;
};

/** Corroboration for a copied primitive array search: the parent creates
 * the helper and contains its ordered loop/guard/format opcode lines. This
 * only admits a template; lexical matching and the type proof still decide. */
export function nativePrimitiveSearchLines(module:BytecodeModule): ReadonlySet<number> {
  const admitted=new Set<number>(), byLine=new Map<number,number>();
  const generic=[Op.FORGPREP,Op.FORGLOOP,Op.JUMPXEQKNIL,Op.CONCAT];
  const numeric=[Op.FORNPREP,Op.FORNLOOP,Op.JUMPXEQKNIL,Op.CONCAT];
  const fallback=[Op.FORGPREP,Op.FORGLOOP,Op.JUMPXEQKNIL,Op.LOADK];
  let budget=500000;
  for(const p of module.prototypes)
    if(p.id!==module.mainProtoId)byLine.set(p.lineDefined,(byLine.get(p.lineDefined)??0)+1);
  for(const parent of module.prototypes) {
    if(!parent.lineInfo || parent.instructions.length>12000)continue;
    const candidates=new Map<number,number>();
    for(const i of parent.instructions){
      if(--budget<0)return admitted;
      const k=i.opcode===Op.DUPCLOSURE ? parent.constants[i.d] : undefined;
      const id=i.opcode===Op.NEWCLOSURE ? parent.childProtoIds[i.d] : k?.kind==='closure' ? k.protoId : undefined;
      if(id!==undefined && !candidates.has(id))candidates.set(id,i.pc);
    }
    for(const [id,after] of candidates) {
      const child=module.prototypes[id];
      if(!child?.lineInfo || !child.lineDefined || byLine.get(child.lineDefined)!==1 ||
         child.instructions.length>80)continue;
      const hasConcat=child.instructions.some(i=>i.opcode===Op.CONCAT);
      const marker=child.instructions.some(i=>i.opcode===Op.FORNPREP)?numeric:hasConcat?generic:fallback;
      const anchors=child.instructions.filter(i=>marker.includes(i.opcode));
      if(anchors.length!==marker.length || !anchors.every((i,k)=>i.opcode===marker[k]))continue;
      const lines=anchors.map(i=>lineAt(child,i.pc));
      if(lines.some(l=>l===undefined || l<=child.lineDefined) || lines[0]!==lines[1] ||
         lines[2]===lines[3])continue;
      const literalFallback=marker===fallback ? child.constants[anchors[3]!.d] : undefined;
      if(marker===fallback && literalFallback?.kind!=='string')continue;
      const same=(a:typeof anchors[number],k:number)=>{
        if(a.opcode!==marker[k] || lineAt(parent,a.pc)!==lines[k])return false;
        if(a.opcode===Op.FORGLOOP)return a.aux===anchors[k]!.aux;
        if(a.opcode===Op.LOADK){
          const value=parent.constants[a.d];
          return literalFallback?.kind==='string' && value?.kind==='string' && value.value===literalFallback.value;
        }
        return true;
      };
      for(let index=0;index<parent.instructions.length;index++) {
        if(--budget<0)return admitted;
        const start=parent.instructions[index]!;
        if(start.pc<=after || !same(start,0))continue;
        let check=1;
        for(let j=index+1;j<Math.min(parent.instructions.length,index+40)&&check<marker.length;j++) {
          if(--budget<0)return admitted;
          if(same(parent.instructions[j]!,check))check++;
        }
        if(check===marker.length){admitted.add(child.lineDefined);break;}
      }
    }
  }
  return admitted;
}

/** Recover a whole private primitive computation, including its loop state.
 *
 * Exact lexical matching establishes the computation; a separate type proof
 * excludes calls, globals, metamethods and environment reads. One fresh array
 * of primitive entries may be the argument of a native generic-for loop;
 * its allocation crosses only leading inert primitive declarations.
 * The added activation therefore has no observer in its body, whether or not
 * a compiler chooses to inline it. This pass never requests optimization 2.
 * Every helper return has a fixed primitive arity. The result declaration
 * requests exactly one value, including when the retained helper returns more.
 * Other copied locals must have no references outside the consumed region.
 */
export function recoverPrimitiveRegions(ast: Chunk, evidence: ReadonlySet<number>, recoveredHelpers?: Set<string>): Chunk {
  if (!evidence.size) return ast;
  const {bindings, globals} = analyzeBindings(ast.body);
  // A restored call needs its callee/argument/result window even when it
  // replaces locals. Do not rely on the native inliner to save registers.
  if (rewriteRegisterCount(bindings, ast.body) > 180) return ast;
  const names = new NameAllocator([...globals, ...bindings.map(binding => binding.name)]);
  const owners = new Map<object, LexicalBinding>();
  const declared = new Map<object, LexicalBinding[]>();
  for (const binding of bindings) {
    for (const ref of [...binding.reads, ...binding.writes]) owners.set(ref.node, binding);
    const group = declared.get(binding.declaration) ?? [];
    group.push(binding); declared.set(binding.declaration, group);
  }
  let budget = 100_000;
  // Matching, liveness and replacement use node identities. A shared syntax
  // node can denote two lexical occurrences, including an excluded closure
  // body. Decline DAG input rather than conflate those occurrences.
  if (!nodes(ast, false, true)) return ast;
  const replacements = new Map<object, object>();
  const primitiveBindings = new Map<LexicalBinding, number | undefined>();
  function literal(value: Extract<Expression, {kind: 'literal'}>['value']): number | undefined {
    return value === null ? NIL : typeof value === 'boolean' ? BOOLEAN : typeof value === 'number' ? NUMBER :
      typeof value === 'string' ? STRING : undefined;
  }
  type ReadType=(binding:LexicalBinding)=>number|undefined;
  function narrowNil(test:Expression, holds:boolean, read:ReadType):ReadType {
    test=unparen(test);
    if(test.kind!=="binary" || (test.op!=="==" && test.op!=="~=")) return read;
    const left=unparen(test.left),right=unparen(test.right);
    const other=left.kind==="literal" && left.value===null ? right :
      right.kind==="literal" && right.value===null ? left : undefined;
    const owner=other?.kind==="identifier" && owners.get(other);
    const previous=owner && read(owner);
    if(!owner || !previous)return read;
    const next=(holds === (test.op==="==")) ? previous & NIL : previous & ~NIL;
    // Do not use an impossible arm as a proof about an unknown value.
    return next ? binding=>binding===owner?next:read(binding) : read;
  }
  function type(e: Expression, read: ReadType, depth = 0, rows?:RowProof, scan?:ScanProof): number | undefined {
    if (--budget < 0 || depth > 32) return;
    const next = (value: Expression) => type(value, read, depth + 1,rows,scan);
    if (e.kind === 'paren') return next(e.expression);
    if (e.kind === 'literal') return rows && typeof e.value==='string' && e.value.length>64 ? undefined:literal(e.value);
    if (e.kind === 'identifier') { const owner = owners.get(e); return owner && read(owner); }
    if (e.kind==='index' && scan) {
      const receiver=unparen(e.table), key=unparen(e.key);
      if(receiver.kind==='identifier' && owners.get(receiver)===scan.table &&
          key.kind==='identifier' && owners.get(key)===scan.index && next(key)===NUMBER)
        return NUMBER | NIL;
      return;
    }
    if (e.kind==='property' && rows) {
      const row=unparen(e.object);
      const table=row.kind==='index'?unparen(row.table):undefined;
      const index=row.kind==='index'?unparen(row.key):undefined;
      if (table?.kind==='identifier' && owners.get(table)===rows.table &&
          index?.kind==='identifier' && rows.safeIndices.has(owners.get(index)!) &&
          next(index)===NUMBER) return rows.source.fields.get(e.name);
      return;
    }
    if (e.kind === 'unary') {
      const value = next(e.argument);
      return e.op === 'not' && value ? BOOLEAN : e.op === '-' && value === NUMBER ? NUMBER :
        e.op === '#' && (value === STRING || value === ARRAY || value === ROWS) ? NUMBER : undefined;
    }
    if (e.kind === 'binary') {
      const left = next(e.left);
      if (!left) return;
      const right = scan && (e.op==='and'||e.op==='or') ?
        type(e.right,narrowNil(e.left,e.op==='and',read),depth+1,rows,scan) : next(e.right);
      if (!right) return;
      if (e.op === 'and' || e.op === 'or') return left | right;
      if (e.op === '==' || e.op === '~=') return BOOLEAN;
      if (arithmetic.has(e.op) && left === NUMBER && right === NUMBER) return NUMBER;
      if (e.op === '..') {
        const l=unparen(e.left),r=unparen(e.right), bounded=(value:Expression)=>
          value.kind==='literal' && typeof value.value==='string' && value.value.length<=64;
        if (left===NUMBER && right===STRING && bounded(r) || left===STRING && right===NUMBER && bounded(l) ||
            rows && (left===NUMBER||left===STRING) && (right===NUMBER||right===STRING)) return STRING;
      }
      if (ordering.has(e.op) && left === right && (left === NUMBER || left === STRING)) return BOOLEAN;
      return;
    }
    if (e.kind === 'if-expr') {
      let result=0, alternateRead=read;
      for (const arm of [{test:e.test,value:e.consequent},...e.branches]) {
        if (!type(arm.test,alternateRead,depth+1,rows,scan)) return;
        const value=type(arm.value,narrowNil(arm.test,true,alternateRead),depth+1,rows,scan);
        if (!value) return;
        result|=value;
        alternateRead=narrowNil(arm.test,false,alternateRead);
      }
      const alternate=type(e.alternate,alternateRead,depth+1,rows,scan);
      return alternate ? result | alternate : undefined;
    }
  }
  function immutable(binding: LexicalBinding, seen = new Set<LexicalBinding>()): number | undefined {
    if (--budget < 0 || binding.writes.length || seen.has(binding)) return;
    if (primitiveBindings.has(binding)) return primitiveBindings.get(binding);
    const d = binding.declaration;
    if (d.kind === 'numeric-for') return NUMBER;
    if (d.kind !== 'local') return;
    const value = d.values[binding.declarationIndex!];
    if (!value) return d.values.length === 0 ? NIL : undefined;
    seen.add(binding);
    const result = type(value, owner => immutable(owner, seen));
    seen.delete(binding); primitiveBindings.set(binding, result); return result;
  }
  function arrayElements(e: Expression): number | undefined {
    e = unparen(e);
    if (--budget < 0 || e.kind !== 'table' || e.fields.length > 64) return;
    let elements = 0;
    for (const field of e.fields) {
      if (field.key || field.name !== undefined) return;
      const value = type(field.value, immutable);
      if (!value || value & ARRAY) return;
      elements |= value & ~NIL; // Native table iteration skips nil entries.
    }
    return elements || NIL;
  }
  const knownRows=new Map<LexicalBinding,RowCollection|null>();
  let parents:Map<object,object>|undefined, assignmentTargets:Set<Expression>|undefined;
  function indexParents():boolean {
    if(parents)return budget>0;
    parents=new Map();assignmentTargets=new Set();
    const pending:object[]=[ast.body];
    while (pending.length) {
      if (--budget<0)return false;
      const parent=pending.pop()!,s=parent as Statement;
      if (s.kind==='assign')for (const t of s.targets)assignmentTargets.add(t);
      else if(s.kind==='compound-assign')assignmentTargets.add(s.target);
      for (const child of Object.values(parent))if(child && typeof child==='object'){
        parents.set(child,parent);pending.push(child);
      }
    }
    return true;
  }
  const scanFacts=new Map<LexicalBinding,boolean>();
  function scanArray(e:Expression):LexicalBinding|undefined {
    e=unparen(e);
    const b=e.kind==='identifier'?owners.get(e):undefined;
    const d=b?.declaration;
    if(!b || b.captured || b.writes.length || d?.kind!=='local' || d.names.length!==1 || d.values.length!==1)return;
    if(scanFacts.has(b))return scanFacts.get(b)?b:undefined;
    const value=unparen(d.values[0]!);
    scanFacts.set(b,false);
    const numberLiteral=(e:Expression):boolean=>{
      e=unparen(e);
      if(e.kind==='unary' && e.op==='-')e=unparen(e.argument);
      return e.kind==='literal' && typeof e.value==='number';
    };
    if(value.kind!=='table' || value.fields.length>64 || value.fields.some(f=>f.name!==undefined || f.key ||
       !numberLiteral(f.value)) || !indexParents())return;
    if(b.reads.some(r=>{
      if(--budget<0||r.declarationRoot)return true;
      const p=parents!.get(r.node) as Expression|undefined;
      return p?.kind!=='index'||p.table!==r.node||assignmentTargets!.has(p);
    }))return;
    scanFacts.set(b,true);
    return b;
  }
  function rowCollection(e:Expression):RowCollection|undefined {
    e=unparen(e);
    if (e.kind!=='identifier') return;
    const b=owners.get(e), d=b?.declaration;
    if (!b || b.captured || b.writes.length||d?.kind!=='local'||d.names.length!==1||d.values.length!==1) return;
    if (knownRows.has(b))return knownRows.get(b)??undefined;
    knownRows.set(b,null);
    const value=unparen(d.values[0]!);
    if (value.kind!=='table'||!value.fields.length||value.fields.length>24) return;
    let fields:Map<string,number>|undefined;
    for (const row of value.fields) {
      if (--budget<0 || row.key || row.name!==undefined || row.value.kind!=='table' ||
          !row.value.fields.length || row.value.fields.length>12) return;
      const names=new Map<string,number>();
      for (const property of row.value.fields) {
        if (property.name===undefined || property.key || property.list || names.has(property.name) ||
            property.value.kind!=='literal' || property.value.value===null ||
            typeof property.value.value==='string'&&property.value.value.length>64) return;
        const tag=literal(property.value.value);
        if(tag!==NUMBER && tag!==BOOLEAN && tag!==STRING)return;
        names.set(property.name,tag);
      }
      if (fields && (fields.size!==names.size || [...names].some(([k,v])=>fields!.get(k)!==v))) return;
      fields=names;
    }
    if (!indexParents())return;
    if (!fields || b.reads.some(ref=>{
      if (--budget<0||ref.declarationRoot)return true;
      const link=parents!.get(ref.node) as Expression|undefined;
      if(link?.kind==='unary'&&link.op==='#'&&link.argument===ref.node)return false;
      if(link?.kind!=='index'||link.table!==ref.node)return true;
      const property=parents!.get(link) as Expression|undefined;
      return property?.kind!=='property'||property.object!==link||assignmentTargets!.has(property);
    })) return;
    const proven={fields,length:value.fields.length};
    knownRows.set(b,proven);
    return proven;
  }
  function arraySource(e:Expression, staged?:LexicalBinding):Expression {
    const value=unparen(e), decl=staged?.declaration;
    return value.kind==='identifier' && staged && owners.get(value)===staged && decl?.kind==='local' ? decl.values[0]! : e;
  }
  const argumentType = (e: Expression, staged?:LexicalBinding) => rowCollection(e) ? ROWS : scanArray(e) ? SCAN :
    arrayElements(arraySource(e,staged)) ? ARRAY : type(e, immutable);
  function same(a: Expression, b: Expression, depth = 0): boolean {
    if (--budget < 0 || depth > 32) return false;
    a = unparen(a); b = unparen(b);
    if (a.kind === 'identifier' && b.kind === 'identifier') return !!owners.get(a) && owners.get(a) === owners.get(b);
    if (a.kind === 'literal' && b.kind === 'literal') return Object.is(a.value, b.value);
    if (a.kind === 'unary' && b.kind === 'unary') return a.op === b.op && same(a.argument, b.argument, depth + 1);
    if (a.kind === 'binary' && b.kind === 'binary') return a.op === b.op && same(a.left, b.left, depth + 1) && same(a.right, b.right, depth + 1);
    return false;
  }
  function matchExpression(p: Expression, v: Expression, target: Target, match: Match, depth = 0): boolean {
    if (--budget < 0 || depth > 32) return false;
    p = unparen(p); v = unparen(v);
    if (p.kind === 'identifier') {
      const owner = owners.get(p);
      if (!owner) return false;
      if (target.params.includes(owner)) {
        const kind = argumentType(v,match.stagedArray);
        if (!kind) return false;
        const prior = match.args.get(owner);
        // Two printed table constructors are two allocations, even if an AST
        // accidentally shares the node object. No structural table aliases.
        if (prior) return kind !== ARRAY && same(prior, v);
        match.args.set(owner, v); return true;
      }
      return v.kind === 'identifier' && !!match.locals.get(owner) && match.locals.get(owner) === owners.get(v);
    }
    const child = (a: Expression, b: Expression) => matchExpression(a, b, target, match, depth + 1);
    if (p.kind === 'literal' && v.kind === 'literal') return Object.is(p.value, v.value);
    if (p.kind === 'unary' && v.kind === 'unary') return p.op === v.op && child(p.argument, v.argument);
    if (p.kind === 'binary' && v.kind === 'binary') return p.op === v.op && child(p.left, v.left) && child(p.right, v.right);
    if (p.kind==='property' && v.kind==='property') return p.name===v.name && child(p.object,v.object);
    if (p.kind==='index' && v.kind==='index') return child(p.table,v.table) && child(p.key,v.key);
    if (p.kind === 'if-expr' && v.kind === 'if-expr') return p.branches.length === v.branches.length &&
      child(p.test, v.test) && child(p.consequent, v.consequent) && child(p.alternate, v.alternate) &&
      p.branches.every((branch, i) => child(branch.test, v.branches[i]!.test) && child(branch.value, v.branches[i]!.value));
    return false;
  }
  function bind(p: object, v: object, match: Match): boolean {
    const left = declared.get(p), right = declared.get(v);
    if (!left?.length || left.length !== right?.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (left[i]!.captured || right[i]!.captured || match.locals.has(left[i]!)) return false;
      match.locals.set(left[i]!, right[i]!);
    }
    return true;
  }
  function matchBlock(pattern: Statement[], actual: Statement[], target: Target, match: Match, depth = 0): boolean {
    if (--budget < 0 || depth > 24 || pattern.length !== actual.length) return false;
    const expr = (a: Expression, b: Expression) => matchExpression(a, b, target, match);
    const body = (a: Block, b: Block) => matchBlock(a.statements, b.statements, target, match, depth + 1);
    return pattern.every((p, index) => {
      if (--budget < 0) return false;
      const v = actual[index]!;
      // A copied helper's leading result local can reuse a previous
      // physical/lexical scratch. Match only a deterministic literal reset
      // of that one result; never introduce a new shadow for the outer cell.
      if (depth === 0 && index === 0 && p.kind === 'local' && v.kind === 'assign' &&
          p.names.length === 1 && p.values.length === 1 && v.targets.length === 1 && v.values.length === 1 &&
          v.targets[0]?.kind === 'identifier' && unparen(p.values[0]!).kind === 'literal' &&
          unparen(v.values[0]!).kind === 'literal') {
        const before=declared.get(p)?.[0], cell=owners.get(v.targets[0]);
        if (!before || before!==target.result || before.captured || !cell || cell.captured ||
            cell.declaration.kind!=='local' || !expr(p.values[0]!,v.values[0]!)) return false;
        match.locals.set(before,cell);
        match.reusedResult=cell;
        return true;
      }
      if (p.kind === 'local' && v.kind === 'local') return p.names.length === v.names.length &&
        p.values.length === v.values.length && p.values.every((value, i) => expr(value, v.values[i]!)) && bind(p, v, match);
      if (p.kind === 'assign' && v.kind === 'assign') return p.targets.length === v.targets.length &&
        p.values.length === v.values.length && p.targets.every((value, i) => expr(value, v.targets[i]!)) &&
        p.values.every((value, i) => expr(value, v.values[i]!));
      if (p.kind === 'compound-assign' && v.kind === 'compound-assign') return p.op === v.op && expr(p.target, v.target) && expr(p.value, v.value);
      if (p.kind === 'if' && v.kind === 'if') return p.branches.length === v.branches.length &&
        !!p.alternate === !!v.alternate && expr(p.test, v.test) && body(p.consequent, v.consequent) &&
        p.branches.every((branch, i) => expr(branch.test, v.branches[i]!.test) && body(branch.body, v.branches[i]!.body)) &&
        (!p.alternate || body(p.alternate, v.alternate!));
      if (p.kind === 'while' && v.kind === 'while') return expr(p.test, v.test) && body(p.body, v.body);
      if (p.kind === 'repeat' && v.kind === 'repeat') return body(p.body, v.body) && expr(p.test, v.test);
      if (p.kind === 'numeric-for' && v.kind === 'numeric-for') {
        if (!!p.step!==!!v.step || !expr(p.stop,v.stop) || p.step&&!expr(p.step,v.step!)) return false;
        const a=unparen(p.start),b=unparen(v.start);
        // Recover a folded small integral first index only when the other
        // operand is a proved private row array and the addend is exactly 1.
        const row=[...match.args.values()].some(e=>rowCollection(e)!==undefined);
        const recovered=row && a.kind==='binary' && a.op==='+' &&
          a.right.kind==='literal' && a.right.value===1 && a.left.kind==='identifier' &&
          target.params.includes(owners.get(a.left)!) && b.kind==='literal' &&
          typeof b.value==='number' && Number.isInteger(b.value) && b.value>=1 && b.value<=25 &&
          expr(a.left,{kind:'literal',value:b.value-1});
        return (recovered||expr(p.start,v.start)) && bind(p,v,match) && body(p.body,v.body);
      }
      if (p.kind === 'generic-for' && v.kind === 'generic-for') return p.iterators.length === 1 && v.iterators.length === 1 &&
        p.names.length <= 2 && expr(p.iterators[0]!, v.iterators[0]!) && bind(p, v, match) && body(p.body, v.body);
      if (p.kind === 'do' && v.kind === 'do') return body(p.body, v.body);
      return p.kind === v.kind && (p.kind === 'break' || p.kind === 'continue');
    });
  }
  /** A whole-binding fixed point proves every value ever stored, including
   * a loop-carried cell. Types are an overestimate; uncertainty rejects. */
  function proveRows(target:Target,match:Match,table:LexicalBinding,source:RowCollection):RowProof|undefined {
    if(target.params.length!==2 || target.prefix.length!==2 || target.returns.length!==1)return;
    const [setup,loop]=target.prefix;
    if(setup?.kind!=='local'||setup.names.length!==1||setup.values.length!==1||
        setup.values[0]?.kind!=='literal'||setup.values[0].value!==null||loop?.kind!=='numeric-for')return;
    const stop=unparen(loop.stop), step=loop.step&&unparen(loop.step);
    if(stop.kind!=='unary'||stop.op!=='#'||owners.get(unparen(stop.argument))!==table ||
        step&&(step.kind!=='literal'||step.value!==1))return;
    const index=declared.get(loop)?.[0], found=declared.get(setup)?.[0];
    if(!index||index.captured||index.writes.length||!found||found.captured||!found.writes.length)return;
    const small=(expression:Expression):number|undefined=>{
      const e=unparen(expression);
      if(e.kind==='literal'&&typeof e.value==='number'&&Number.isInteger(e.value)&&Math.abs(e.value)<=64)return e.value;
      if(e.kind==='identifier') {
        const arg=match.args.get(owners.get(e)!);
        return arg?.kind==='literal'&&typeof arg.value==='number'&&Number.isInteger(arg.value)&&Math.abs(arg.value)<=64
          ? arg.value : undefined;
      }
      if(e.kind==='binary'&&e.op==='+'&&e.right.kind==='literal'&&e.right.value===1&&e.left.kind==='identifier'){
        const v=small(e.left);return v===undefined?undefined:v+1;
      }
    };
    const start=small(loop.start), loopNodes=nodes(loop.body);
    if(start===undefined || start<1 || start>source.length+1 || !loopNodes ||
       found.writes.some(ref=>ref.statement.kind!=='assign'||!loopNodes.has(ref.statement)||
         ref.statement.targets.length!==1||ref.statement.values.length!==1||
         owners.get(unparen(ref.statement.values[0]!))!==index))return;
    return {table,source,safeIndices:new Set([index,found])};
  }
  function proveScan(target:Target,table:LexicalBinding):ScanProof|undefined {
    const [setup,loop]=target.prefix;
    if(target.params.length!==1||target.prefix.length!==2||target.returns.length!==1||
       setup?.kind!=='local'||setup.names.length!==1||setup.values.length!==1||
       setup.values[0]?.kind!=='literal'||setup.values[0].value!==0||loop?.kind!=='repeat'||
       loop.body.statements.length!==2)return;
    const index=declared.get(setup)?.[0], tail=unparen(target.returns[0]!);
    const [step,read]=loop.body.statements;
    if(!index||index.captured||index.writes.length!==1||owners.get(tail)!==index||
       step?.kind!=='compound-assign'||step.op!=='+'||owners.get(step.target)!==index||
       step.value.kind!=='literal'||step.value.value!==1||read?.kind!=='local'||read.names.length!==1||
       read.values.length!==1)return;
    const access=unparen(read.values[0]!), test=unparen(loop.test);
    if(access.kind!=='index'||owners.get(unparen(access.table))!==table||owners.get(unparen(access.key))!==index||
       test.kind!=='binary'||test.op!=='or')return;
    const left=unparen(test.left), output=declared.get(read)?.[0];
    if(!output||left.kind!=='binary'||left.op!=='=='||owners.get(unparen(left.left))!==output||
       left.right.kind!=='literal'||left.right.value!==null)return;
    return {table,index};
  }
  function primitive(target: Target, match: Match): boolean {
    const state = new Map<LexicalBinding, number>();
    let arrays = 0, rows:RowProof|undefined, scan:ScanProof|undefined;
    for (const param of target.params) {
      const value = match.args.get(param), kind = value && argumentType(value,match.stagedArray);
      if (!kind) return false;
      if (kind === ARRAY) arrays++;
      if(kind===SCAN){
        if(scan||rows)return false;
        scan=proveScan(target,param);
        if(!scan)return false;
      }
      if (kind === ROWS) {
        if (rows || scan || !value) return false;
        rows=proveRows(target,match,param,rowCollection(value)!);
        if (!rows) return false;
      }
      state.set(param, kind);
    }
    if (arrays) {
      if(rows||scan)return false;
      const loopIndex = target.prefix.findIndex(s => s.kind === 'generic-for');
      if (arrays !== 1 || loopIndex < 0 || target.prefix.slice(0, loopIndex).some(s =>
          s.kind !== 'local' || s.values.some(e => unparen(e).kind !== 'literal'))) return false;
    }
    const statements: Statement[] = [], loops: Loop[] = [];
    const pending: Array<[Statement[], number]> = [[target.prefix, 0]];
    while (pending.length) {
      if (--budget < 0 || statements.length > 128) return false;
      const [body, depth] = pending.pop()!;
      for (const s of body) {
        statements.push(s);
        if (s.kind === 'local' && s.values.length <= s.names.length) {
          for (const binding of declared.get(s) ?? []) state.set(binding, 0);
        } else if (s.kind === 'assign' || s.kind === 'compound-assign') {
          const targets = s.kind === 'assign' ? s.targets : [s.target];
          if (targets.some(e => e.kind !== 'identifier' || !match.locals.has(owners.get(e)!) || owners.get(e)!.captured)) return false;
          if (s.kind === 'assign' && s.targets.length !== s.values.length) return false;
        } else if (s.kind === 'if') {
          pending.push([s.consequent.statements, depth], ...s.branches.map(branch => [branch.body.statements, depth] as [Statement[], number]));
          if (s.alternate) pending.push([s.alternate.statements, depth]);
        } else if (s.kind === 'while' || s.kind === 'repeat' || s.kind === 'numeric-for' || s.kind === 'generic-for') {
          loops.push(s); pending.push([s.body.statements, depth + 1]);
          if (s.kind === 'numeric-for') for (const binding of declared.get(s) ?? []) state.set(binding, NUMBER);
          if (s.kind === 'generic-for') {
            const iterator = s.iterators[0] && unparen(s.iterators[0]);
            const parameter = iterator?.kind === 'identifier' ? owners.get(iterator) : undefined;
            const argument = parameter && match.args.get(parameter), elements = argument && arrayElements(arraySource(argument,match.stagedArray));
            if (s.iterators.length !== 1 || s.names.length > 2 || !elements) return false;
            for (const binding of declared.get(s) ?? []) state.set(binding, binding.declarationIndex === 0 ? NUMBER : elements);
          }
        } else if (s.kind === 'do') pending.push([s.body.statements, depth]);
        else if ((s.kind !== 'break' && s.kind !== 'continue') || !depth) return false;
      }
    }
    if (!loops.length || loops.length > 8 || statements.length > 128) return false;
    const valueType = (e: Expression) => type(e, owner => state.get(owner),0,rows,scan);
    function writes(s: Statement): Array<[LexicalBinding | undefined, Expression | undefined]> {
      if (s.kind === 'local') return (declared.get(s) ?? []).map(binding => [binding, s.values[binding.declarationIndex!]]);
      if (s.kind === 'assign') return s.targets.map((value, index) => [owners.get(value), s.values[index]]);
      if (s.kind === 'compound-assign') return [[owners.get(s.target), {kind: 'binary', op: s.op, left: s.target, right: s.value}]];
      return [];
    }
    let converged = false;
    for (let round = 0; round <= state.size * 5; round++) {
      let changed = false;
      for (const s of statements) for (const [binding, value] of writes(s)) {
        if (--budget < 0 || !binding || !state.has(binding)) return false;
        const kind = value ? valueType(value) : NIL;
        const prior = state.get(binding)!;
        if (kind && (kind | prior) !== prior) {state.set(binding, kind | prior); changed = true;}
      }
      if (!changed) {converged = true; break;}
    }
    if (!converged) return false;
    for (const s of statements) {
      if (--budget < 0) return false;
      if (writes(s).some(([binding, value]) => {
        const kind = value ? valueType(value) : NIL, known = binding && state.get(binding);
        return !kind || !known || (kind | known) !== known;
      })) return false;
      if ((s.kind === 'while' || s.kind === 'repeat') && !valueType(s.test)) return false;
      if (s.kind === 'if' && (!valueType(s.test) || s.branches.some(branch => !valueType(branch.test)))) return false;
      if (s.kind === 'numeric-for' && (valueType(s.start) !== NUMBER || valueType(s.stop) !== NUMBER || s.step && valueType(s.step) !== NUMBER)) return false;
    }
    return target.returns.every(value => {
      const kind = valueType(value);
      const expr=unparen(value), source=expr.kind==='identifier' ? owners.get(expr) : undefined;
      const cell=source && match.reusedResult && match.locals.get(source);
      const annotation=cell?.declaration.kind==='local' ? cell.declaration.types?.[cell.declarationIndex!] : undefined;
      if (annotation==='number' && kind!==NUMBER) return false;
      return !!kind && !(kind & (ARRAY|ROWS|SCAN));
    });
  }
  function target(fn: FunctionDeclaration): Target | undefined {
    if (!fn.local || fn.isVararg || !fn.line || !evidence.has(fn.line) || fn.params.length > 8) return;
    const group = declared.get(fn) ?? [], binding = group.find(b => b.scope !== fn.body);
    const params = group.filter(b => b.scope === fn.body);
    if (!binding || binding.writes.length || params.length !== fn.params.length || params.some(b => b.writes.length)) return;
    const last = fn.body.statements.at(-1);
    if (last?.kind !== 'return' || !last.values.length || last.values.length > 4) return;
    let returns=last.values, prefix=fn.body.statements.slice(0,-1);
    const guard=prefix.at(-1);
    const otherwise=returns.length===1?unparen(returns[0]!):undefined;
    // Luau can lower a two-return nil guard to a value diamond in the caller.
    // Keep the original expression occurrences so lexical matching still
    // requires exactly the same loop state in the test and fallback arm.
    if(otherwise?.kind==='identifier' && guard?.kind==='if' && !guard.branches.length &&
        !guard.alternate && guard.consequent.statements.length===1) {
      const early=guard.consequent.statements[0], test=unparen(guard.test);
      const value=early?.kind==='return'&&early.values.length===1?unparen(early.values[0]!):undefined;
      const left=test.kind==='binary'?unparen(test.left):undefined;
      const right=test.kind==='binary'?unparen(test.right):undefined;
      if(test.kind==='binary' && test.op==='==' && left?.kind==='identifier' && same(left,otherwise) &&
          right?.kind==='literal' && right.value===null && value?.kind==='literal' && typeof value.value==='string') {
        returns=[{kind:'if-expr',test:guard.test,consequent:value,branches:[],alternate:otherwise}];
        prefix=prefix.slice(0,-1);
      }
    }
    const first = unparen(returns[0]!);
    const result = first.kind === 'identifier' ? owners.get(first) : undefined;
    if (prefix.length < 2 || prefix.length > 12 || !prefix.some(s => s.kind === 'local')) return;
    const directResult = result && !result.captured && result.declaration.kind === 'local' && prefix.includes(result.declaration) ? result : undefined;
    const members = nodes(prefix);
    const allowed = new Set(['block', 'local', 'assign', 'compound-assign', 'if', 'while', 'repeat', 'numeric-for', 'generic-for',
      'break', 'continue', 'do', 'identifier', 'literal', 'unary', 'binary', 'if-expr', 'paren', 'property', 'index']);
    if (!members || members.size > 256 || ![...members].some(node => ['while', 'repeat', 'numeric-for', 'generic-for'].includes((node as Statement).kind)) ||
        [...members].some(node => (node as Statement).kind && !allowed.has((node as Statement).kind))) return;
    // O2 can erase a parameter-only guard before copying the loop. A
    // retained search loop can prove the true arm, but its other parameters
    // still have to be recovered from the actual operands. No guessing the
    // eliminated argument of a discarded loop.
    const guarded=prefix.flatMap((s,i)=>{
      if (s.kind!=='if' || s.branches.length || s.consequent.statements.length!==1 ||
          s.consequent.statements[0]?.kind!=='generic-for') return [];
      const test=unparen(s.test), gate=test.kind==='identifier' && owners.get(test);
      if (!gate || !params.includes(gate) || gate.reads.length!==1 || gate.reads[0]?.node!==test) return [];
      return [{prefix:[...prefix.slice(0,i),s.consequent.statements[0],...prefix.slice(i+1)],gate}];
    });
    return {fn, binding, params, prefix, result: directResult, returns,
      ...(guarded.length===1?{provenArm:guarded[0]}:{})};
  }
  function nodes(root: unknown, immediate = false, unique = false): Set<object> | undefined {
    const result = new Set<object>(), pending = [root];
    while (pending.length) {
      if (--budget < 0) return;
      const value = pending.pop();
      if (!value || typeof value !== 'object') continue;
      const kind = (value as {kind?: string}).kind;
      if (unique && kind !== undefined && result.has(value)) return;
      result.add(value);
      // A consumer expression must execute in this activation. Searching a
      // closure body could replace its constant return with a new upvalue;
      // even a primitive NaN capture changes DUPCLOSURE identity sharing.
      if (immediate && (kind === 'function-expr' || kind === 'function-decl' || kind === 'block')) continue;
      if (Array.isArray(value)) pending.push(...value);
      else for (const [key, child] of Object.entries(value))
        if (!['definition', 'slotDefinitions', 'debugDeclaration', 'closureIdentity', 'creationSite', 'evaluation'].includes(key)) pending.push(child);
    }
    return result;
  }
  function visible(e: Expression, scope: Map<string, LexicalBinding>): boolean {
    const refs = nodes(e);
    return !!refs && [...refs].every(node => {
      const binding = owners.get(node);
      return !binding || scope.get(binding.name) === binding;
    });
  }
  function region(body: Block, start: number, available: Map<string, Target>, scope: Map<string, LexicalBinding>):
      {count: number; statement: Statement; helper: string; extraDeclaration?: Statement; replace?: [Expression, Expression]} | undefined {
    let selected: {count: number; statement: Statement; helper: string; extraDeclaration?: Statement; replace?: [Expression, Expression]} | undefined;
    const alternatives=[...available.values()].flatMap(target=>target.provenArm ?
      [target,{...target,prefix:target.provenArm.prefix,fixedGate:target.provenArm.gate}]:[target]);
    for (const target of alternatives) {
      if (--budget < 0 || start + target.prefix.length > body.statements.length) continue;
      let actual = body.statements.slice(start, start + target.prefix.length);
      let match: Match = {args: new Map(), locals: new Map()};
      let staged: Extract<Statement,{kind:'local'}>|undefined;
      let stagedCell:LexicalBinding|undefined;
      let keepStagedRows=false;
      if (target.fixedGate) match.args.set(target.fixedGate,{kind:'literal',value:true});
      if (!matchBlock(target.prefix, actual, target, match)) {
        const d=body.statements[start+1];
        const owner=d?.kind==='local' && declared.get(d)?.[0];
        if (target.fixedGate || d?.kind!=='local' || d.names.length!==1 || d.values.length!==1 ||
            !owner || owner.captured || owner.writes.length) continue;
        const scan=target.params.length===1 && target.prefix[1]?.kind==='repeat' && !!target.result;
        const before=body.statements[start], setup=before?.kind==='local'?before.values[0]:undefined;
        const rows=target.params.length===2 && target.prefix[1]?.kind==='numeric-for' && !target.result &&
          before?.kind==='local' && before.names.length===1 && before.values.length===1 &&
          setup?.kind==='literal' && setup.value===null && owner.name!==target.binding.name;
        const table=unparen(d.values[0]!);
        const array=target.prefix.length===2 && target.prefix[1]?.kind==='generic-for' && !target.result &&
          before?.kind==='local' && before.names.length===1 && before.values.length===1 &&
          setup?.kind==='literal' && setup.value===null && table.kind==='table' && table.fields.length<=64 &&
          table.fields.every(field=>!field.key && field.name===undefined && unparen(field.value).kind==='literal') &&
          owner.reads.length===1;
        if (!scan&&!rows&&!array)continue;
        actual=body.statements.slice(start,start+target.prefix.length+1).filter((_,i)=>i!==1);
        match={args:new Map(),locals:new Map(),...(array?{stagedArray:owner}:{})};
        if(!matchBlock(target.prefix,actual,target,match))continue;
        const head=match.args.get(target.params[0]!);
        keepStagedRows=rows && [...match.args.values()].some(arg=>owners.get(unparen(arg))===owner && !!rowCollection(arg));
        const consumeArray=array && [...match.args.values()].some(arg=>owners.get(unparen(arg))===owner);
        if (!keepStagedRows && !consumeArray && (!scan || !head || scanArray(head)!==owner)) continue;
        staged=d;stagedCell=owner;
      }
      const result=target.result&&match.locals.get(target.result), members=nodes(staged?[staged,...actual]:actual);
      if (!members || !keepStagedRows && stagedCell?.reads.some(ref=>!members.has(ref.node))) continue;
      const consumed=actual.length+Number(!!staged);
      if (!result) {
        const consumer=body.statements[start+consumed], values=nodes(consumer,true);
        if (keepStagedRows && (consumer?.kind!=='local' || consumer.names.length!==1 || consumer.values.length!==1))continue;
        if (!consumer || !values) continue;
        const expressions = [...values].filter((node): node is Expression =>
          ['identifier', 'literal', 'unary', 'binary', 'if-expr'].includes((node as Expression).kind));
        let hit: {value: Expression; match: Match; retained?:Statement} | undefined, ambiguous = false;
        for (const value of expressions) {
          const trial = {args: new Map(match.args), locals: new Map(match.locals), stagedArray:match.stagedArray};
          if (!matchExpression(target.returns[0]!, value, target, trial)) continue;
          const resultNodes = nodes(value);
          if (!resultNodes) continue;
          const outside=[...trial.locals.values()].filter(binding=>[...binding.reads,...binding.writes]
            .some(ref=>!members.has(ref.node) && !resultNodes.has(ref.node)));
          let retained:Statement|undefined;
          if (outside.length) {
            if (!target.fixedGate || outside.length!==1 || consumer.kind!=='local' ||
                consumer.values.length!==1 || consumer.values[0]!==value) continue;
            const cell=outside[0]!,decl=cell.declaration;
            const reset=body.statements[start+consumed+1];
            if (cell.scope!==body || cell.captured || decl.kind!=='local' || actual[0]!==decl ||
                decl.names.length!==1 || decl.values.length!==1 || unparen(decl.values[0]!).kind!=='literal' ||
                cell.name===target.binding.name || reset?.kind!=='assign' ||
                reset.targets.length!==1 || reset.values.length!==1 || owners.get(reset.targets[0]!)!==cell ||
                unparen(reset.values[0]!).kind!=='literal' ||
                cell.reads.some(ref=>ref.statement===consumer&&!resultNodes.has(ref.node))) continue;
            // No statement comes between the pure result expression and the
            // literal overwrite. Retain its local binding for later uses,
            // but there is no observation of the old loop state after it.
            retained=decl;
          }
          if (hit) {ambiguous = true; break;}
          hit = {value, match: trial, retained};
        }
        if (ambiguous || !hit || hit.match.args.size !== target.params.length || !primitive(target, hit.match)) continue;
        const boundArgs = target.params.map(param => hit!.match.args.get(param)!);
        if(hit.match.stagedArray && boundArgs.some(arg=>{
          const expr=unparen(arg);
          if(expr.kind==='literal')return false;
          const owner=expr.kind==='identifier'?owners.get(expr):undefined;
          return !owner || owner!==hit!.match.stagedArray && !immutable(owner);
        }))continue;
        const args=boundArgs.map(arg=>arraySource(arg,hit!.match.stagedArray));
        const active=keepStagedRows && stagedCell ? new Map(scope).set(stagedCell.name,stagedCell):scope;
        if (!args.every(arg => visible(arg,active))) continue;
        const retained=keepStagedRows?staged:hit.retained;
        if(!keepStagedRows && retained?.kind==='local' && args.some(arg=>{
          const refs=nodes(arg);
          return !refs || [...refs].some(x=>(x as Expression).kind==='identifier' &&
            (x as {name?:string}).name===retained.names[0]);
        })) continue;
        if (selected) return;
        const call: Expression = {kind: 'call', callee: ident(target.binding.name), args: cloneAst(args), open: false};
        if (consumer.kind === 'local' && consumer.names.length === 1 && consumer.values.length === 1 && consumer.values[0] === hit.value) {
          selected = {count: consumed + 1, statement: {...consumer, values: [call]},
            helper: target.binding.name,extraDeclaration:retained};
        } else {
          const name = names.reserve('inlineResult');
          selected = {count: consumed, statement: {kind: 'local', names: [name], values: [call]},
            helper: target.binding.name, replace: [hit.value, ident(name)]};
        }
        continue;
      }
      if (match.args.size !== target.params.length || !primitive(target, match) || result.scope !== body || result.declaration.kind !== 'local') continue;
      // If the copied loop leaves a second returned scratch live, keep
      // exactly that second result. Any other escaping computation declines.
      const outside=[...match.locals.values()].filter(binding=>binding!==result &&
        [...binding.reads,...binding.writes].some(ref=>!members.has(ref.node)));
      let sibling:LexicalBinding|undefined;
      if (outside.length) {
        if (!match.reusedResult || outside.length!==1 || target.returns.length!==2) continue;
        const expr=unparen(target.returns[1]!);
        const binding=expr.kind==='identifier' && owners.get(expr);
        if (!binding || match.locals.get(binding)!==outside[0]) continue;
        sibling=outside[0];
        if (!sibling || sibling.captured || sibling.scope!==body ||
            sibling.declaration.kind!=='local' || sibling.declaration.names.length!==1 ||
            !actual.includes(sibling.declaration) || sibling.name===result.name || sibling.name===target.binding.name ||
            sibling.declaration.debugDeclaration || sibling.declaration.preserveEvaluationOrder ||
            sibling.declaration.types?.[0]!==undefined && sibling.declaration.types[0]!=="number") continue;
      }
      const args = staged ? [staged.values[0]!] : target.params.map(param => match.args.get(param)!);
      if (!args.every(arg => visible(arg, scope))) continue;
      if (selected) return; // Competing helpers decline rather than guess.
      const d = result.declaration, index = result.declarationIndex!;
      const call: Expression = {kind:'call',callee:ident(target.binding.name),args:cloneAst(args),open:false};
      let statement:Statement, extraDeclaration:Statement|undefined;
      if (match.reusedResult) {
        const declaredType=d.types?.[index];
        if (match.reusedResult!==result || scope.get(result.name)!==result ||
            declaredType!==undefined && declaredType!=="number") continue;
        const bodyNodes=nodes(target.fn.body);
        // The old caller cell is not reset until the new call returns. Its
        // value cannot form an argument. Avoid allocations/observable weak
        // lifetimes while we defer that overwrite.
        if (!bodyNodes || [...bodyNodes].some(e=>(e as Expression).kind==='binary' && (e as {op?:string}).op==='..') ||
            args.some(arg=> {
              const refs=nodes(arg);
              return !refs || [ARRAY,ROWS,SCAN].includes(argumentType(arg)??0) || [...refs].some(e=>owners.get(e)===result ||
                sibling && (e as Expression).kind==='identifier' && (e as {name?:string}).name===sibling.name);
            })) continue;
        if (sibling?.declaration.kind==='local') {
          extraDeclaration={kind:'local',names:[sibling.name],values:[],
            ...(sibling.declaration.types?{types:sibling.declaration.types}:{})};
        }
        statement={kind:'assign',targets:[ident(result.name),...(sibling?[ident(sibling.name)]:[])],values:[call]};
      } else {
        statement={kind:'local',names:[result.name],values:[call],...(d.types?{types:[d.types[index]]}:{})};
      }
      selected = {count: consumed, statement, helper: target.binding.name, extraDeclaration};
    }
    return budget > 0 ? selected : undefined;
  }
  function walk(body: Block, inherited: Map<string, Target>, inheritedScope: Map<string, LexicalBinding>): void {
    if (--budget < 0) return;
    const available = new Map(inherited), scope = new Map(inheritedScope), output: Statement[] = [];
    let changed = false;
    const bindScope = (node: object) => {
      const nested = new Map(scope);
      for (const binding of declared.get(node) ?? []) nested.set(binding.name, binding);
      return nested;
    };
    for (let i = 0; i < body.statements.length; i++) {
      const s = body.statements[i]!;
      const found = region(body, i, available, scope);
      if (found) {
        if (found.replace) replacements.set(...found.replace);
        if (found.extraDeclaration) output.push(found.extraDeclaration);
        output.push(found.statement); recoveredHelpers?.add(found.helper); changed = true;
        for (const consumed of body.statements.slice(i, i + found.count)) for (const binding of declared.get(consumed) ?? []) {
          scope.set(binding.name, binding); available.delete(binding.name);
        }
        i += found.count - 1; continue;
      }
      output.push(s);
      if (s.kind === 'function-decl') {
        const group = declared.get(s) ?? [];
        for (const binding of group.filter(b => b.scope !== s.body)) {scope.set(binding.name, binding); available.delete(binding.name);}
        const members = nodes(s.body);
        const captured = new Set(bindings.filter(b => b.reads.some(ref => members?.has(ref.node)) && b.depth < (group.find(b => b.scope === s.body)?.depth ?? Infinity)));
        const inherited = new Map([...available].filter(([, value]) => captured.has(value.binding)));
        walk(s.body, inherited, bindScope(s));
        const candidate = target(s);
        if (candidate) available.set(candidate.binding.name, candidate);
      } else if (s.kind === 'local') {
        for (const binding of declared.get(s) ?? []) {scope.set(binding.name, binding); available.delete(binding.name);}
      } else if (s.kind === 'if') {
        walk(s.consequent, available, scope); for (const branch of s.branches) walk(branch.body, available, scope);
        if (s.alternate) walk(s.alternate, available, scope);
      } else if (s.kind === 'while' || s.kind === 'repeat' || s.kind === 'do') walk(s.body, available, scope);
      else if (s.kind === 'numeric-for' || s.kind === 'generic-for') {
        const names = bindScope(s), targets = new Map([...available].filter(([name, value]) => names.get(name) === value.binding));
        walk(s.body, targets, names);
      }
    }
    if (changed) replacements.set(body, replaceReferences({...body, statements: output}, replacements));
  }
  walk(ast.body, new Map(), new Map());
  return replacements.size ? replaceReferences(ast, replacements) : ast;
}
