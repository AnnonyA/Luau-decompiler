import {ident, type Block, type Chunk, type Expression, type IfStatement, type LocalDeclaration, type Statement} from '../ast/Ast.js';
import {rewriteRegisterCount} from './RegisterBudget.js';
import {NameAllocator} from './Naming.js';
import {analyzeBindings, type LexicalBinding} from '../analysis/Bindings.js';

const terminal = (body: readonly Statement[]): boolean => body.at(-1)?.kind === 'return';

/** A split guard can duplicate a complete continuation, including its loop
 * and return. Keep the existing outer copy only when both copies have the
 * same meaning under scope-aware one-to-one binder matching. Never compare
 * by printed names, move closures, or shorten any live branch-local prefix. */
export function recoverCommonTerminalTails(ast: Chunk): Chunk {
  // Cheap structural preflight: most functions have no duplicated multi-
  // statement continuation, so avoid cloning or another binding walk.
  if (!tailCandidates(ast.body).length && !ladderCandidates(ast.body).length && !joinCandidates(ast.body).length && !branchEffectCandidates(ast.body).length && !nestedEffectCandidates(ast.body).length) return ast;
  const root = structuredClone(ast);
  const {bindings,globals} = analyzeBindings(root.body);
  const owners = new Map<object, LexicalBinding>(), declared = new Map<object, LexicalBinding[]>();
  const ambiguous = new Set<object>();
  for (const binding of bindings) {
    for (const ref of [...binding.reads, ...binding.writes]) {
      const previous = owners.get(ref.node);
      if (previous && previous !== binding) ambiguous.add(ref.node);
      owners.set(ref.node, binding);
    }
    const peers = declared.get(binding.declaration) ?? [];
    peers.push(binding);
    declared.set(binding.declaration, peers);
  }
  let fuel = 75_000;
  function same(left: unknown, right: unknown, local: Map<LexicalBinding, LexicalBinding>,
    origin?: {witness: boolean}): boolean {
    if (--fuel < 0) return false;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
        left.every((node,index) => same(node,right[index],local,origin));
    }
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return Object.is(left,right);
    const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'function-decl' || a.kind === 'function-expr' || a.syntheticLoopTail || b.syntheticLoopTail) return false;
    if (a.kind === 'identifier') {
      if (origin && (ambiguous.has(a) || ambiguous.has(b) ||
          a.unresolvedRegisterOwner !== undefined || b.unresolvedRegisterOwner !== undefined)) return false;
      const x = owners.get(a), y = owners.get(b);
      return x ? !!y && (local.get(x) ?? x) === y : !y && a.name === b.name;
    }
    const binds = a.kind === 'local' || a.kind === 'numeric-for' || a.kind === 'generic-for';
    const ignored = new Set(['definition','slotDefinitions','debugDeclaration','evaluation','nativeReturn']);
    if (binds) {
      const x = declared.get(a), y = declared.get(b);
      if (!x || !y || x.length !== y.length ||
          x.some((binding,index) => binding.captured || y[index]!.captured)) return false;
      for (let i = 0; i < x.length; i++) local.set(x[i]!, y[i]!);
      ignored.add('names');
      if (a.kind === 'numeric-for') ignored.add('name');
    }
    if (origin) {
      for (const key of ['definition','evaluation','nativeReturn','slotDefinitions'] as const) {
        if (a[key] === undefined && b[key] === undefined) continue;
        if (!same(a[key], b[key], local)) return false;
        if (key !== 'slotDefinitions' && a[key] != null) origin.witness = true;
      }
    }
    const keys = new Set([...Object.keys(a),...Object.keys(b)]);
    for (const key of keys) if (!ignored.has(key) && !same(a[key],b[key],local,origin)) return false;
    return true;
  }
  let changed = false;
  for (const {branch, cut, outside} of tailCandidates(root.body)) {
    if (fuel <= 0) break;
    const body = branch.consequent.statements;
    if (!same(body.slice(cut),outside,new Map())) continue;
    body.splice(cut);
    changed = true;
  }
  const recoveredGuards=new Set<IfStatement>();
  for(const {outer,inner} of nestedEffectCandidates(root.body)){
    if(fuel<=0)break;
    if(inner.alternate || inner.branches.length) continue;
    const a=inner.consequent.statements,b=outer.alternate!.statements;
    const existing = a.length===1&&b.length===1&&a[0]?.kind==="expression-stmt"&&b[0]?.kind==="expression-stmt" ||
      nativeOrderedGuard(outer.test)&&sameNativeEffectLane(a,b);
    const origin={witness:false};
    if (existing ? !same(a,b,new Map()) : !same(a,b,new Map(),origin)||!origin.witness) continue;
    // In the failure arm B is only observed when A was true. In the
    // success arm no effect is emitted. Inverting in condition context keeps
    // the same left-to-right observations even for non-boolean truthy values.
    outer.test={kind:'binary',op:'or',left:inverseTest(outer.test),right:inner.test};
    outer.consequent=inner.consequent;
    outer.alternate=undefined;
    recoveredGuards.add(outer);
    changed=true;
  }
  if(recoveredGuards.size)joinRecoveredGuards(root.body,recoveredGuards);
  for(const {container,branch} of branchEffectCandidates(root.body)){
    if(fuel<=0)break;
    const arms=[branch.consequent,...branch.branches.map(arm=>arm.body),branch.alternate!];
    const suffix=arms.at(-1)!.statements.at(-1)!;
    if(!arms.every(arm=>same(arm.statements.at(-1),suffix,new Map())))continue;
    const at=container.statements.indexOf(branch);
    if(at<0)continue;
    for(const arm of arms)arm.statements.pop();
    if(!branch.alternate!.statements.length)branch.alternate=undefined;
    container.statements.splice(at+1,0,suffix);
    changed=true;
  }
  let frames:Map<Block,Block>|undefined;
  const frameBudgets=new Map<Block,number>();
  function frameFor(block: Block):Block|undefined {
    if (!frames) {
      frames=new Map();
      const pending:Array<[unknown,Block]>=[[root.body,root.body]];
      for(let budget=75_000;pending.length&&budget>0;budget--) {
        const [node,frame]=pending.pop()!;
        if (!node || typeof node!=='object') continue;
        const record=node as Record<string,unknown>;
        if (record.kind==='block') frames.set(node as Block,frame);
        for(const [key,child] of Object.entries(record)) {
          if (key==='body' && (record.kind==='function-decl'||record.kind==='function-expr')) {
            pending.push([child,child as Block]);
          } else pending.push([child,frame]);
        }
      }
    }
    return frames.get(block);
  }
  for (const {container, branch} of ladderCandidates(root.body)) {
    if (fuel <= 0) break;
    const index = container.statements.indexOf(branch);
    if (index < 0 || branch.alternate) continue;
    const outside = container.statements.slice(index+1);
    const arms = [branch.consequent,...branch.branches.map(b=>b.body)];
    // A direct early-return guard makes its following elseif equivalent
    // to a separate statement. Use the split only as a matching view;
    // do not change the program unless there is a proved common suffix.
    const views=arms.map(arm=>splitReturnFlags(arm.statements));
    const max = Math.min(outside.length,12,...views.map(arm=>arm.length-1));
    for (let count=max; count>=3 && fuel>0; count--) {
      const outsidePrefix=outside.slice(0,-count);
      if (outsidePrefix.length>4 || !closedPrefix(outsidePrefix)) continue;
      const shared=outside.slice(-count);
      const prefixes=views.map(arm=>arm.slice(0,-count));
      const locals=prefixes.flatMap(p=>p.filter(s=>s.kind==='local'||s.kind==='function-decl'));
      if (locals.length>1) continue;
      const lift=locals[0];
      if (lift) {
        if (lift.kind!=='local' || lift.names.length!==1 || lift.values.length!==1 ||
            lift.types?.some(Boolean) || lift.syntheticLoopTail || hasNestedFunction(lift.values[0])) continue;
        const name=lift.names[0]!;
        const binding=declared.get(lift)?.[0];
        // An existing name may not shadow any other lexical or external cell.
        // One fresh, uncaptured local can keep its value alive until the same
        // function exit: declare nil first, then initialize in the same arm
        // and order. The other arms have no additional live object.
        if (!binding || binding.captured || globals.has(name) ||
            bindings.some(other=>other!==binding && other.name===name)) continue;
        const frame=frameFor(container);
        if (!frame) continue;
        let budget=frameBudgets.get(frame);
        if(budget===undefined) budget=rewriteRegisterCount(bindings.filter(b=>frameFor(b.scope)===frame),frame);
        if (budget>=160) continue;
        frameBudgets.set(frame,budget);
      }
      if (!views.every(arm=>same(arm.slice(-count),shared,new Map()))) continue;
      // All original successful guards skipped the outer prefix because
      // their terminal return ran first. Turn that otherwise-only prefix
      // into an explicit alternative, not an unconditional side effect.
      if (outsidePrefix.length) branch.alternate={kind:'block',statements:outsidePrefix};
      for (const [at,arm] of arms.entries()) arm.statements=prefixes[at]!;
      container.statements.splice(index+1,outsidePrefix.length);
      if (lift?.kind==='local') {
        const arm=arms.find(a=>a.statements.includes(lift))!;
        const setter:Statement={kind:'assign',targets:[ident(lift.names[0]!)],values:lift.values};
        arm.statements[arm.statements.indexOf(lift)]=setter;
        const declaration:LocalDeclaration={kind:'local',names:lift.names.slice(),values:[]};
        container.statements.splice(index,0,declaration);
        const frame=frameFor(container)!;
        frameBudgets.set(frame, (frameBudgets.get(frame) ?? 160)+1);
      }
      changed=true;
      break;
    }
  }
  const names=new NameAllocator([...globals,...bindings.map(b=>b.name)]);
  for (const {container,branch} of joinCandidates(root.body)) {
    if (fuel<=0) break;
    if (branch.alternate || branch.branches.length) continue;
    const index=container.statements.indexOf(branch);
    if(index<0) continue;
    const inside=branch.consequent.statements, outside=container.statements.slice(index+1);
    if (inside.length!==outside.length || !terminal(inside) || !terminal(outside)) continue;
    const x=inside[0],y=outside[0];
    if (!safeJoinLocal(x) || !safeJoinLocal(y)) continue;
    const a=declared.get(x)?.[0],b=declared.get(y)?.[0];
    if(!a || !b || a.captured || b.captured || !same(inside.slice(1),outside.slice(1),new Map([[a,b]]))) continue;
    const frame=frameFor(container);
    if(!frame) continue;
    let budget=frameBudgets.get(frame);
    if(budget===undefined) budget=rewriteRegisterCount(bindings.filter(binding=>frameFor(binding.scope)===frame),frame);
    if(budget>=160) continue;
    frameBudgets.set(frame,budget+1);
    // Only the initializers differ. Preserve their conditional evaluation,
    // then carry the selected object in a single fresh slot until the same
    // terminal continuation. Keeping one existing spelling is allowed only
    // when introducing it before the test cannot capture anything.
    const preferred=b.name;
    const merged=globals.has(preferred) || bindings.some(other=>other!==a && other!==b && other.name===preferred)
      ? names.take(preferred) : preferred;
    if(merged!==preferred) for (const ref of [...b.reads,...b.writes]) ref.node.name=merged;
    const store=(value:LocalDeclaration):Statement=>({kind:'assign',targets:[ident(merged)],values:value.values});
    branch.consequent.statements=[store(x)];
    branch.alternate={kind:'block',statements:[store(y)]};
    container.statements.splice(index+1,1);
    container.statements.splice(index,0,{kind:'local',names:[merged],values:[]});
    changed=true;
  }
  return changed ? root : ast;
}



/** A surrounding guard with no other statements has no intermediate binding
 * or effect. Combine only current proofs, not unrelated authored nesting. */
function joinRecoveredGuards(root:Block,recovered:Set<IfStatement>):void {
  const pending:unknown[]=[root],guards:IfStatement[]=[];
  for(let budget=50000;pending.length&&budget>0;budget--){
    const node=pending.pop();
    if(!node||typeof node!=='object')continue;
    if((node as IfStatement).kind==='if')guards.push(node as IfStatement);
    pending.push(...Object.values(node));
  }
  if(pending.length)return;
  for(const outer of guards.reverse()){
    if(outer.alternate||outer.branches.length||outer.consequent.statements.length!==1)continue;
    const inner=outer.consequent.statements[0];
    if(inner?.kind!=='if'||inner.alternate||inner.branches.length||!recovered.has(inner))continue;
    outer.test={kind:'binary',op:'and',left:outer.test,right:inner.test};
    outer.consequent=inner.consequent;
    recovered.add(outer);
  }
}

function inverseTest(value:Expression, budget=32):Expression {
  if(budget<=0)return {kind:'unary',op:'not',argument:value};
  if(value.kind==='paren')return inverseTest(value.expression,budget-1);
  if(value.kind==='unary'&&value.op==='not')return value.argument;
  if(value.kind==='binary'){
    if(value.op==='=='||value.op==='~=')return {...value,op:value.op==='=='?'~=':'=='};
    if(value.op==='and'||value.op==='or')return {...value,op:value.op==='and'?'or':'and',
      left:inverseTest(value.left,budget-1),right:inverseTest(value.right,budget-1)};
  }
  return {kind:'unary',op:'not',argument:value};
}

/** Duplicated multi-statement effect lanes may join only when the native
 * call PC agrees. Equal printed calls on separate authored paths don't
 * identify the same observation site. */
function sameNativeEffectLane(a: Statement[], b: Statement[]): boolean {
  if (a.length<2 || a.length>8 || a.length!==b.length) return false;
  const final=(body: Statement[])=>{
    const s=body.at(-1);
    const e=s?.kind==="expression-stmt"?s.expression:undefined;
    return e?.kind==="method-call"||e?.kind==="call"?e.evaluation:undefined;
  };
  const x=final(a), y=final(b);
  return x!==undefined&&y!==undefined&&x.ownerProtoId===y.ownerProtoId&&x.pc===y.pc&&
    [...a.slice(0,-1),...b.slice(0,-1)].every(s=>s.kind==="assign"||s.kind==="compound-assign");
}

function nativeOrderedGuard(test:Expression, budget=8):boolean {
  if (budget<1) return false;
  if (test.kind==="paren") return nativeOrderedGuard(test.expression,budget-1);
  if (test.kind==="unary" && test.op==="not") return nativeOrderedGuard(test.argument,budget-1);
  return test.kind==="binary" && (test.nativeReadOrder===true ||
    (test.op==="and"||test.op==="or") &&
    (nativeOrderedGuard(test.left,budget-1)||nativeOrderedGuard(test.right,budget-1)));
}

function nestedEffectCandidates(root:Block):Array<{outer:IfStatement;inner:IfStatement}> {
  const candidates:Array<{outer:IfStatement;inner:IfStatement}>=[];
  const pending:unknown[]=[root];
  for(let allowance=50000;pending.length&&allowance>0;allowance--){
    const node=pending.pop();
    if(!node||typeof node!=='object')continue;
    pending.push(...Object.values(node));
    const outer=node as IfStatement;
    if(outer.kind!=='if'||outer.branches.length||outer.consequent.statements.length!==1||!outer.alternate)continue;
    const inner=outer.consequent.statements[0];
    if(inner?.kind!=='if'||inner.branches.length)continue;
    const a=inner.consequent.statements,b=outer.alternate.statements;
    if(a.length===0 || a.length!==b.length || a.length>64) continue;
    // Visit the spine from its innermost guard out. Once a child has
    // consolidated both arms, its parent can be proved against that result.
    candidates.push({outer,inner});
  }
  return candidates.reverse();
}

/** Both sides reaching an identical effect may share that statement even if
 * the callee (including a global error) is overridden and returns normally.
 * Do not shorten a branch-local lifetime, such as one that keeps a weakly held
 * object alive while evaluating arguments. */
function branchEffectCandidates(root:Block):Array<{container:Block;branch:IfStatement}> {
  const candidates:Array<{container:Block;branch:IfStatement}>=[];
  const pending:unknown[]=[root];
  for(let allowance=50000;pending.length&&allowance>0;allowance--){
    const node=pending.pop();
    if(!node||typeof node!=='object')continue;
    pending.push(...Object.values(node));
    if((node as Block).kind!=='block')continue;
    const container=node as Block;
    for(const branch of container.statements){
      if(branch.kind!=='if'||!branch.alternate||branch.branches.length>4)continue;
      const arms=[branch.consequent,...branch.branches.map(arm=>arm.body),branch.alternate];
      if(arms.some(arm=>arm.statements.length>1)&&arms.every(arm=>arm.statements.at(-1)?.kind==='expression-stmt'&&closedPrefix(arm.statements.slice(0,-1))))
        candidates.push({container,branch});
    }
  }
  return candidates.reverse();
}

function tailCandidates(root: Block): Array<{branch: IfStatement; cut: number; outside: Statement[]}> {
  const result: Array<{branch: IfStatement; cut: number; outside: Statement[]}> = [];
  const pending: unknown[] = [root];
  for (let budget = 75_000; pending.length && budget > 0; budget--) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    pending.push(...Object.values(node));
    if ((node as Block).kind !== 'block') continue;
    const {statements} = node as Block;
    if (statements.length < 4 || !terminal(statements)) continue;
    for (let index = Math.max(0,statements.length-18); index < statements.length-3; index++) {
      const branch = statements[index]!;
      if (branch.kind !== 'if' || branch.alternate || branch.branches.length) continue;
      const body = branch.consequent.statements;
      if (!terminal(body)) continue;
      const outside = statements.slice(index+1);
      // Very short arms can be clearer as two distinct guard exits.
      if (outside.length > 12 || body.length <= outside.length) continue;
      const cut = body.length - outside.length;
      // Ending the arm before a branch-local cell dies can change weak-table
      // observations even when the continuation never names that cell.
      if (body.slice(0,cut).some(s => s.kind === 'local' || s.kind === 'function-decl')) continue;
      result.push({branch,cut,outside});
    }
  }
  return result.reverse();
}


/** Outer lexical cells retain their lifetimes; no prefix-local lifetime may
 * end earlier merely because the common exit moved out of an arm. */
function closedPrefix(prefix: readonly Statement[]): boolean {
  return prefix.every(s=>s.kind!=='local' && s.kind!=='function-decl');
}

function ladderCandidates(root: Block): Array<{container:Block; branch:IfStatement}> {
  const candidates:Array<{container:Block;branch:IfStatement}>=[];
  const pending: unknown[]=[root];
  for (let allowance=75_000;pending.length && allowance>0;allowance--) {
    const node=pending.pop();
    if (!node || typeof node!=='object') continue;
    pending.push(...Object.values(node));
    if ((node as Block).kind!=='block') continue;
    const container = node as Block;
    const {statements}=container;
    if (!terminal(statements)) continue;
    for(let i=Math.max(0,statements.length-17);i<=statements.length-4;i++) {
      const branch=statements[i]!;
      if (branch.kind!=='if' || branch.alternate || branch.branches.length<1 || branch.branches.length>4) continue;
      if ([branch.consequent,...branch.branches.map(b=>b.body)].every(arm=>
          arm.statements.length>=4 && terminal(arm.statements))) candidates.push({container,branch});
    }
  }
  return candidates.reverse();
}


function hasNestedFunction(value: unknown): boolean {
  const pending=[value];
  for(let budget=1024;pending.length&&budget>0;budget--) {
    const node=pending.pop();
    if (!node || typeof node!=='object') continue;
    const record=node as Record<string,unknown>;
    if(record.kind==='function-expr'||record.kind==='function-decl') return true;
    for(const child of Object.values(record)) pending.push(child);
  }
  return pending.length!==0;
}


function splitReturnFlags(statements: Statement[]): Statement[] {
  return statements.flatMap(s=>{
    if (s.kind!=='if' || s.alternate || s.branches.length!==1 || s.consequent.statements.length!==1) return [s];
    const exit=s.consequent.statements[0]!;
    if(exit.kind!=='return' || exit.values.length!==0) return [s];
    const next=s.branches[0]!;
    return [{...s,branches:[]},{kind:'if',test:next.test,consequent:next.body,branches:[]}];
  });
}


function safeJoinLocal(s:Statement|undefined):s is LocalDeclaration {
  return !!s && s.kind==='local' && s.names.length===1 && s.values.length===1 &&
    !s.types?.some(Boolean) && !s.syntheticLoopTail && !hasNestedFunction(s.values[0]);
}

function joinCandidates(root:Block):Array<{container:Block;branch:IfStatement}> {
  const result:Array<{container:Block;branch:IfStatement}>=[];
  const pending:unknown[]=[root];
  for(let allowance=75_000;pending.length&&allowance>0;allowance--) {
    const node=pending.pop();
    if(!node||typeof node!=='object') continue;
    pending.push(...Object.values(node));
    if((node as Block).kind!=='block') continue;
    const container=node as Block, {statements}=container;
    if(!terminal(statements)) continue;
    for(let index=Math.max(0,statements.length-13);index<statements.length-4;index++) {
      const b=statements[index]!;
      if(b.kind==='if' && !b.branches.length && !b.alternate &&
          b.consequent.statements.length===statements.length-index-1 &&
          terminal(b.consequent.statements) &&
          safeJoinLocal(b.consequent.statements[0]) && safeJoinLocal(statements[index+1])) result.push({container,branch:b});
    }
  }
  return result.reverse();
}
