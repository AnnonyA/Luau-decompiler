import type {Block, Expression, Statement} from '../ast/Ast.js';
import type {LexicalBinding} from '../analysis/Bindings.js';

const numericOps=new Set(['+','-','*','/','//','%','^']);
function unwrap(e:Expression):Expression {
  while(e.kind==='paren')e=e.expression;
  return e;
}
/** This narrow template isolates a captured-cell counter. Do not blanket-
 * assume that arbitrary dormant functions with unknown inputs are harmless. */
export function closedCellUpdate(
  fn:Extract<Statement,{kind:'function-decl'}>, owners:ReadonlyMap<object,LexicalBinding>,
):LexicalBinding|undefined {
  if(!fn.local||fn.isVararg||fn.body.statements.length!==2)return;
  const [update,tail]=fn.body.statements;
  if(tail?.kind!=='return'||tail.values.length!==1)return;
  const returned=unwrap(tail.values[0]!);
  if(returned.kind!=='identifier')return;
  const state=owners.get(returned);
  if(!state?.captured)return;
  let operand:Expression;
  if(update?.kind==='compound-assign' && update.target.kind==='identifier' &&
      owners.get(update.target)===state && numericOps.has(update.op))operand=unwrap(update.value);
  else if(update?.kind==='assign' && update.targets.length===1 && update.values.length===1 &&
      update.targets[0]?.kind==='identifier' && owners.get(update.targets[0])===state) {
    const value=unwrap(update.values[0]!);
    if(value.kind!=='binary'||!numericOps.has(value.op)||owners.get(unwrap(value.left))!==state)return;
    operand=unwrap(value.right);
  } else return;
  const formal=operand.kind==='identifier'?owners.get(operand):undefined;
  return formal?.scope===fn.body && formal.declaration===fn ? state:undefined;
}

// A single arithmetic store in a private dormant helper cannot invalidate
// the live numeric invariant. Its only parameter use is the exact store
// operand. If any use of the helper survives, the independent live-call proof
// must instead validate that argument on every reachable direct call.
function dormantCellStore(fn:Extract<Statement,{kind:'function-decl'}>,
  owners:ReadonlyMap<object,LexicalBinding>):boolean {
  const [s]=fn.body.statements;
  if(fn.params.length!==1||fn.body.statements.length!==1||s?.kind!=='compound-assign'||
     s.target.kind!=='identifier'||!numericOps.has(s.op))return false;
  const cell=owners.get(s.target),formal=owners.get(unwrap(s.value));
  return !!cell?.captured&&cell.depth<(formal?.depth??-1)&&formal?.declaration===fn&&
    formal.scope===fn.body&&formal.reads.length===1&&!formal.writes.length&&!formal.captured;
}

/** A retained declaration can have no original calls when the native compiler
 * expanded them all. For other declarations every read must be the callee of
 * a direct call. A positional scalar argument is checked at each such use;
 * an open result, missing slot, alias, exported value, or callback fails.
 * New recovered calls separately prove that their supplied args are numeric.
 * The opt-in live extension proves the *entry value*, not a mutable cell's
 * later type; the state invariant checks all stores independently. */
export function closedNumericFormals(
  root:Block, groups:ReadonlyMap<object,LexicalBinding[]>, owners:ReadonlyMap<object,LexicalBinding>,
  numeric:(arg:Expression)=>boolean, spend:()=>boolean, liveEntries=false,
):ReadonlySet<LexicalBinding> {
  const eligible:Array<{callee:LexicalBinding;params:LexicalBinding[];arity:number}>=[];
  const wanted=new Set<object>();
  for(const [node,group] of groups) {
    if(!spend())return new Set();
    const fn=node as LexicalBinding['declaration'];
    if(fn.kind!=='function-decl'||!fn.local||fn.isVararg||!fn.params.length||fn.params.length>8)continue;
    const callee=group.find(b=>b.scope!==fn.body);
    if(!callee||callee.writes.length||callee.reads.some(r=>r.declarationRoot))continue;
    const live=liveEntries&&callee.reads.length>0;
    if(!live&&!closedCellUpdate(fn,owners)&&
       !(liveEntries&&!callee.reads.length&&!callee.captured&&dormantCellStore(fn,owners)))continue;
    const params=group.filter(b=>b.scope===fn.body&&(live||!b.writes.length&&!b.captured));
    for(const r of callee.reads)wanted.add(r.node);
    eligible.push({callee,params,arity:fn.params.length});
  }
  const sites=new Map<object,Extract<Expression,{kind:'call'}>>();
  const ambiguous=new Set<object>();
  if(wanted.size) {
    const work:unknown[]=[root],seen=new Set<object>();
    while(work.length) {
      if(!spend())return new Set();
      const n=work.pop();
      if(!n||typeof n!=='object')continue;
      // Shared AST subtrees can have different lexical owners.
      if(seen.has(n))return new Set();
      seen.add(n);
      const node=n as Expression;
      if(node.kind==='call') {
        let callee=node.callee;
        if(liveEntries){
          callee=unwrap(callee);
          // A reconstructed call-boundary wrapper with literal true has
          // no other callee or hidden evaluation. Don't follow aliases.
          if(callee.kind==='binary'&&callee.op==='and'&&
            callee.left.kind==='literal'&&callee.left.value===true)callee=unwrap(callee.right);
        }
        if(wanted.has(callee)){
          if(sites.has(callee))ambiguous.add(callee);
          sites.set(callee,node);
        }
      }
      if(Array.isArray(n))for(const child of n)work.push(child);
      else for(const [key,value] of Object.entries(n))
        if(!['definition','slotDefinitions','debugDeclaration','closureIdentity','creationSite',
          'evaluation','comparisonSite'].includes(key) && value && typeof value==='object')work.push(value);
    }
  }
  const result=new Set<LexicalBinding>();
  for(const {callee,params,arity} of eligible) {
    if(!spend())return new Set();
    const calls=callee.reads.map(r=>ambiguous.has(r.node)?undefined:sites.get(r.node));
    if(calls.some(s=>!s))continue;
    for(const p of params) {
      if(!spend())return new Set();
      const slot=p.declarationIndex;
      if(slot!==undefined && slot<arity && calls.every(call=>{
        const arg=call?.args[slot];
        return !!arg && numeric(arg);
      }))result.add(p);
    }
  }
  return result;
}
