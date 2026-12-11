import {block, cloneAst, ident, lit, type Block, type Chunk, type Statement, type Expression} from '../ast/Ast.js';
import {mapStatementBlocks,mapStatementExpressions,rewriteExpression} from '../ast/AstWalk.js';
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
  const visit = (node: unknown, repeatBody = false, parameterCount?: number,
    site?:{ownerProtoId:number;pc:number}, inherited=0): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {node.forEach(value => visit(value,false,undefined,undefined,inherited)); return;}
    const record = node as Record<string, unknown>;
    if(record.kind==='block'){
      const body=node as Block;
      // Earlier locals occupy slots throughout a child block, but a
      // separately compiled function starts a new frame.
      let active=parameterCount??inherited;
      for(const s of body.statements){
        visit(s,false,undefined,undefined,active);
        active+=s.kind==='local'?s.names.length:s.kind==='function-decl'&&s.local?1:0;
      }
      if(!repeatBody)closeLifetimes(body,options.foldSingleUseTemps!==false,parameterCount,site,source,inherited);
      return;
    }
    const directFunction = record.kind === 'function-decl' || record.kind === 'function-expr';
    for (const key of Object.keys(record)) {
      const child = record[key];
      const parameters = directFunction && key === 'body' && Array.isArray(record.params) ? record.params.length + (record.kind==='function-decl' && typeof record.name==='string' && record.name.includes(':') ? 1 : 0) : undefined;
      const creation = parameters === undefined ? undefined : (record as unknown as {creationSite?:{ownerProtoId:number;pc:number}}).creationSite;
      const binders = key==='body'?(record.kind==='numeric-for'?1:
        record.kind==='generic-for'&&Array.isArray(record.names)?record.names.length:0):0;
      visit(child, record.kind === 'repeat' && key === 'body', parameters, creation, parameters??inherited+binders);
    }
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
  site?:{ownerProtoId:number;pc:number},source?:LifetimeSource,inherited=0): void {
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
  const parameters=parameterCount ?? inherited;
  if (count + parameters > 190 && !reuseConstructorStaging(body,count,parameters) && count>=400) {
    const spill=stagePrivateRows(body);
    if(spill){
      const {proposed, removed}=spill;
      // The private row store preserves the RHS positions. Temporary lookup
      // snapshots still need their disjoint original lifetimes recycled.
      const remaining=count+1-removed;
      reuseConstructorStaging(proposed,remaining,parameters,true);
      closeCompletedIntervals(proposed);
      // Row handles and scalar snapshots can each be too numerous
      // for the other rewrite to fit on its own. Try both on the
      // same tentative block, then check the combined lexical peak.
      if(activeLexicalPeak(proposed,parameters)>190)
        reusePrivateScalarIntervals(proposed,parameters);
      if(activeLexicalPeak(proposed,parameters)<=190){
        body.statements=proposed.statements;
        return;
      }
    }
  }
  const inheritedPressure=parameterCount===undefined&&inherited>0&&count+inherited>190;
  if (count < 128&&!inheritedPressure) return;
  closeCompletedIntervals(body);
  if ((count>=160||inheritedPressure) && activeLexicalPeak(body,parameters)>190)
    reusePrivateScalarIntervals(body,parameters);
}

/** Reuse storage without moving evaluation. Only single-result locals with
 * provable lifetimes are eligible; a nested read extends the interval to its
 * whole owning statement. Fresh names cannot shadow a binding or global. */
function reusePrivateScalarIntervals(body:Block,parameters:number):void {
  const occurrences=identifierOccurrences(body);
  if(!occurrences)return;
  const {bindings,globals,globalWrites}=analyzeBindings(body);
  const names=new Set([...globals,...globalWrites,...bindings.map(b=>b.name)]);
  const owners=new WeakMap<Statement,number>();
  const index=(s:Statement,at:number):void=>{
    const prior=owners.get(s);
    if(prior===at||prior===-1)return;
    const next=prior===undefined?at:-1;
    owners.set(s,next);
    if(s.kind!=='function-decl')mapStatementBlocks(s,child=>{
      for(const nested of child.statements)index(nested,next);
      return child;
    });
  };
  body.statements.forEach(index);
  const stages:{binding:LexicalBinding;start:number;last:number}[]=[];
  for(const binding of bindings){
    const d=binding.declaration;
    if(binding.scope!==body||binding.captured||binding.writes.length||
      d.kind!=='local'||d.names.length!==1||d.values.length!==1||d.types?.[0]!==undefined||
      d.definition?.debugName||d.debugDeclaration||d.slotDefinitions||
      !['identifier','literal','index','property','call','method-call','unary','binary'].includes(d.values[0]!.kind))continue;
    const start=owners.get(d)??-1;
    if(start<0||body.statements[start]!==d)continue;
    let last=start,valid=true;
    for(const ref of binding.reads){
      const at=owners.get(ref.statement)??-1;
      if(ref.declarationRoot||at<=start||occurrences.get(ref.node)!==1){valid=false;break;}
      last=Math.max(last,at);
    }
    if(valid)stages.push({binding,start,last});
  }
  if(stages.length<32||stages.length>1024)return;
  // Keep the existing bounded search for register reuse. For wider frames,
  // try one private scratch entry per proven binding instead of searching a
  // growing list of simultaneously live slots.
  const wide=stages.length>512;
  stages.sort((a,b)=>a.start-b.start);
  const slots:{name:string;last:number;index:number}[]=[];
  const ownersBySlot:{binding:LexicalBinding;slot:typeof slots[number]}[]=[];
  for(const {binding,start,last} of stages){
    let slot=wide?undefined:slots.find(x=>x.last<start);
    if(!slot){
      let name='';
      if(!wide){
        name='luvexValue'+(slots.length+1);
        while(names.has(name))name+='_';
        names.add(name);
      }
      slot={name,last,index:slots.length+1};
      slots.push(slot);
    }
    slot.last=last;
    ownersBySlot.push({binding,slot});
  }
  const minimumSavings=stages.length-slots.length>=24;
  const build=(scratch?:string):Block=>{
    const edits=new Map<object,object>();
    for(const {binding,slot} of ownersBySlot){
      const d=binding.declaration as Extract<Statement,{kind:'local'}>;
      const storage=():Expression=>scratch===undefined?ident(slot.name):
        {kind:'index',table:ident(scratch),key:lit(slot.index)};
      // Like the scalar local, one assignment target consumes one result.
      const store:Statement={kind:'assign',targets:[storage()],values:d.values};
      edits.set(d,store);
      for(const ref of binding.reads)edits.set(ref.node,scratch===undefined?{...ref.node,name:slot.name}:storage());
    }
    // Rewrite nested reads before substituting their owning declaration.
    const statements=body.statements.map(s=>replaceReferences((edits.get(s) as Statement|undefined)??s,edits));
    const storage:Statement=scratch===undefined
      ? {kind:'local',names:slots.map(s=>s.name),values:[]}
      : {kind:'local',names:[scratch],values:[{kind:'table',fields:[]}]};
    return block([storage,...statements]);
  };
  const packed=wide?undefined:build();
  const scalarPeak=packed===undefined?Infinity:activeLexicalPeak(packed,parameters);
  if(scalarPeak>190){
    // A large set of simultaneously live scalar slots still cannot be
    // declared as locals. Store only the already proved uncaptured values
    // in a private table. Numeric keys have no side effects, no table
    // reference escapes, and nil is preserved by a missing entry.
    let scratch='luvexScratch';
    while(names.has(scratch))scratch+='_';
    const table=build(scratch);
    if(activeLexicalPeak(table,parameters)<=190){
      body.statements=table.statements;
      return;
    }
  }
  if(packed&&minimumSavings&&scalarPeak<activeLexicalPeak(body,parameters))body.statements=packed.statements;
}

/** Keep the original evaluations and allocation order in a constructor
 * with too many staging declarations. Reassign an expired private slot
 * only after its final resolved read, rather than moving a row or lookup
 * past effects to reach its consumer. */
function reuseConstructorStaging(body: Block, count: number, parameters: number, tentative=false): boolean {
  const positions = new Map<Statement,number>();
  for(const [at,statement] of body.statements.entries()){
    positions.set(statement,positions.has(statement)?-1:at);
  }
  const {bindings, globals, globalWrites} = analyzeBindings(body);
  // A long unrolled call chain keeps each scalar result live for only
  // the next few calls. It needs the same slot reuse as constructor
  // staging even though a result can have more than one resolved read.
  const callStage=(s:Statement|Expression):boolean=>s.kind==='local' && s.names.length===1 &&
    /^value\d+$/.test(s.names[0]!) && s.values.length===1 && s.values[0]?.kind==='call';
  const callSeries=bindings.filter(b=>b.scope===body && callStage(b.declaration) &&
    b.reads.filter(ref=>ref.scope===body && callStage(ref.statement)).length>=2).length>=16;
  const occurrences = callSeries ? undefined : identifierOccurrences(body);
  const names = new Map<string, number>();
  // With positional substitutions only this frame's declaration spellings
  // can collide. In an inner block an unrelated shadow is left untouched.
  for (const b of bindings) if(occurrences || b.scope===body) names.set(b.name, (names.get(b.name) ?? 0) + 1);
  const available = (binding:LexicalBinding):boolean => {
    const d=binding.declaration;
    return binding.scope===body && d.kind==='local' && d.names.length===1 &&
      d.values.length===1 && d.types?.[0]===undefined && !d.definition?.debugName &&
      !d.debugDeclaration && !d.slotDefinitions && !binding.captured && !binding.writes.length &&
      names.get(binding.name)===1 && !globals.has(binding.name) && !globalWrites.has(binding.name);
  };

  const candidates = new Map<number, {binding: LexicalBinding; last: number}>();
  for (const binding of bindings) {
    const d = binding.declaration;
    if(d.kind!=='local' || !available(binding))continue;
    const value = d.values[0]!;
    // No function initializer whose local spelling might be observable.
    const lookup = value.kind === 'index' || value.kind === 'property';
    const snapshot = lookup && /^field\d+$/.test(binding.name);
    const lookupPrefix = lookup && /^(?:value|callback)\d+$/.test(binding.name);
    const readStmt=binding.reads[0]?.statement;
    const pack=!occurrences && value.kind==='table' && value.fields.length>16 &&
      readStmt?.kind==='local' && readStmt.values.length===1 &&
      readStmt.values[0]?.kind==='table';
    // Reassigning an expired name does not move the row's allocation
    // or its lookup. Keep anonymous positional rows in their own list.
    const row = /^list\d+$/.test(binding.name) && value.kind === 'table' &&
      (value.fields.length<=16 || pack) && value.fields.every(f => !f.key && !f.name &&
        (f.value.kind==='literal' || f.value.kind==='identifier' ||
          !occurrences && (f.value.kind==='index' || f.value.kind==='property' ||
            pack && f.value.kind==='table')));
    const shortCallStage=callSeries && /^value\d+$/.test(binding.name) &&
      (lookup || value.kind==='call' || value.kind==='binary' || value.kind==='unary');
    if (!snapshot && !lookupPrefix && !row && !shortCallStage) continue;
    const start = positions.get(d);
    if(start===undefined || start<0 || !binding.reads.length ||
       (!shortCallStage && binding.reads.length!==1))continue;
    let last=start, proved=true;
    for(const read of binding.reads){
      const at=positions.get(read.statement);
      if(read.scope!==body || read.declarationRoot || at===undefined || at<=start ||
         (occurrences && occurrences.get(read.node)!==1)){
        proved=false;
        break;
      }
      last=Math.max(last,at);
    }
    if(proved && (snapshot || row || last-start<=(shortCallStage?32:2)))
      candidates.set(start,{binding,last});
  }
  const release = new Map<number, string[]>(), free: string[] = [];
  if(!occurrences && candidates.size){
    let first=Infinity;
    for(const at of candidates.keys())first=Math.min(first,at);
    // Bootstrap lookup locals already own slots. They can become staging
    // storage only if every use belongs to a completed top-level statement.
    // Map statement identities to their enclosing position, rejecting any
    // identity shared across positions. An uncaptured local has no uses in
    // descendant functions, so only structured blocks need to be walked.
    const owners=new WeakMap<Statement,number>();
    const index=(s:Statement,at:number):void=>{
      const prior=owners.get(s);
      if(prior===at)return;
      owners.set(s,prior===undefined?at:-1);
      if(s.kind!=='function-decl')mapStatementBlocks(s,b=>{
        for(const stmt of b.statements)index(stmt,at);
        return b;
      });
    };
    body.statements.forEach(index);
    for(const b of bindings){
      const d=b.declaration,at=positions.get(d as Statement);
      if(d.kind!=='local' || !available(b) || at===undefined || at<0 || at>=first)continue;
      const value=d.values[0]!;
      if(!['identifier','literal','index','property'].includes(value.kind) ||
        b.reads.some(r=>r.declarationRoot || (owners.get(r.statement)??-1)<0 ||
          (owners.get(r.statement)??first)>=first))continue;
      free.push(b.name);
    }
  }
  const reads = new Map<Expression,Expression>(), writes = new Map<Statement, Statement>();
  const localReads=new Map<number,Map<Expression,Expression>>();
  for (let at = 0; at < body.statements.length; at++) {
    for (const name of release.get(at) ?? []) free.push(name);
    const candidate = candidates.get(at);
    if (!candidate) continue;
    const {binding, last} = candidate;
    const s = body.statements[at]! as Extract<Statement, {kind: 'local'}>;
    const expired = free.pop();
    const slot = expired ?? binding.name;
    if (expired !== undefined) {
      writes.set(s, {kind: 'assign', targets: [{kind: 'identifier', name: slot}], values: s.values});
      for(const ref of binding.reads){
        const read=ref.node, replacement:Expression={...read,name:slot};
        if(occurrences)reads.set(read,replacement);
        else{
          const at=positions.get(ref.statement)!;
          let edits=localReads.get(at);
          if(!edits)localReads.set(at,edits=new Map());
          if(edits.has(read))return false;
          edits.set(read,replacement);
        }
      }
    }
    const later = release.get(last + 1);
    if (later) later.push(slot);
    else release.set(last + 1, [slot]);
  }
  // Do not churn local names unless the complete frame fits our
  // conservative lexical target, with room for transient compiler slots.
  if (writes.size && (tentative || count + parameters - writes.size <= 190)) {
    const staged=body.statements.map(s=>writes.get(s)??s);
    if(occurrences)body.statements=replaceReferences(staged,reads);
    else{
      // The whole-tree identity walk was capped. Each use still has one
      // exact lexical statement, so edit only its own expression slots.
      // Commit nothing if any intended use fails position/identity proof.
      for(const [at,edits] of localReads){
        const used=new Set<Expression>();
        let duplicate=false;
        staged[at]=mapStatementExpressions(staged[at]!,expression=>rewriteExpression(expression,node=>{
          const next=edits.get(node);
          if(!next)return node;
          if(used.has(node))duplicate=true;
          used.add(node);
          return next;
        }));
        if(duplicate||used.size!==edits.size)return false;
      }
      body.statements=staged;
    }
    return true;
  }
  return false;
}

/** Peak lexical locals in this frame, excluding independently compiled
 * functions. Loop binders count separately; repeat locals remain active
 * through the condition, which cannot declare new locals in this frame. */
function activeLexicalPeak(body:Block,active:number):number {
  let peak=active;
  for(const s of body.statements){
    if(s.kind==='local')active+=s.names.length;
    else if(s.kind==='function-decl')active+=s.local?1:0;
    else {
      const loop=s.kind==='numeric-for'?1:s.kind==='generic-for'?s.names.length:0;
      mapStatementBlocks(s,child=>{
        peak=Math.max(peak,activeLexicalPeak(child,active+loop));
        return child;
      });
    }
    peak=Math.max(peak,active);
  }
  return peak;
}

/** A failed register staging attempt can still leave too many live rows
 * for a wide list constructor. Store each proven private row once at its
 * former declaration, and read it once at the original list position.
 * This private table has no metatable and cannot escape this frame. */
function stagePrivateRows(body:Block):{proposed:Block;removed:number}|undefined {
  const occurrences=identifierOccurrences(body);
  if(!occurrences)return;
  const {bindings,globals,globalWrites}=analyzeBindings(body);
  const used=new Set([...globals,...globalWrites,...bindings.map(b=>b.name)]);
  const positions=new Map<Statement,number>();
  for(const [at,s] of body.statements.entries())positions.set(s,positions.has(s)?-1:at);
  const fieldsByPosition=new Map<number,Set<Expression>>();
  const rows:{from:number;read:Expression;value:Expression}[]=[];
  for(const b of bindings){
    const decl=b.declaration;
    if(b.scope!==body||b.captured||b.writes.length||b.reads.length!==1||
      decl.kind!=='local'||decl.names.length!==1||decl.values.length!==1||
      decl.types?.[0]!==undefined||decl.definition?.debugName||decl.debugDeclaration||
      decl.slotDefinitions||!/^list\d+$/.test(b.name))continue;
    const value=decl.values[0]!;
    if(value.kind!=='table'||value.fields.length>16)continue;
    const use=b.reads[0]!, dest=use.statement;
    const from=positions.get(decl)??-1,to=positions.get(dest)??-1;
    if(from<0||to<=from||use.scope!==body||use.declarationRoot||occurrences.get(use.node)!==1||
      dest.kind!=='local'||dest.names.length!==1||dest.values.length!==1||
      dest.values[0]?.kind!=='table')continue;
    let fields=fieldsByPosition.get(to);
    if(!fields){
      fields=new Set();
      for(const field of dest.values[0].fields)if(field&&!field.name&&!field.key)fields.add(field.value);
      fieldsByPosition.set(to,fields);
    }
    if(fields.has(use.node))rows.push({from,read:use.node,value});
  }
  if(rows.length<64||rows.length>1024)return;
  let name='luvexRows';
  while(used.has(name))name+='_';
  const replacements=new Map<Expression,Expression>();
  const stores=new Map<number,Statement>();
  for(const {from,read,value} of rows){
    const slot=stores.size+1;
    const index=():Expression=>({kind:'index',table:{kind:'identifier',name},key:{kind:'literal',value:slot}});
    replacements.set(read,index());
    stores.set(from,{kind:'assign',targets:[index()],values:[value]});
  }
  const first=Math.min(...stores.keys());
  const storage:Statement={kind:'local',names:[name],values:[{kind:'table',fields:[]}]};
  const statements=body.statements.flatMap((statement,i)=>{
    const next=replaceReferences(stores.get(i)??statement,replacements);
    return i===first?[storage,next]:[next];
  });
  return {proposed:block(statements),removed:rows.length};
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
  const positions=new Map<Statement,number>();
  for(const [i,s] of body.statements.entries())positions.set(s,positions.has(s)?-1:i);
  const initializerOwners=new Map<Statement,LexicalBinding|null>();
  if(!seen){
    for(const b of bindings)for(const ref of b.reads){
      const s=ref.statement;
      if(ref.scope!==body || s.kind!=='local' || s.values.length!==1 || s.values[0]!==ref.node)continue;
      initializerOwners.set(s,initializerOwners.has(s)?null:b);
    }
  }
  const candidates=new Map<Statement,{node:Expression;owner:LexicalBinding;consumer:Statement}>();
  for(const alias of bindings) {
    const s=alias.declaration;
    if(alias.scope!==body || s.kind!=='local' || s.names.length!==1 ||
      s.types?.[0]!==undefined || s.values.length!==1 || s.values[0]?.kind!=='identifier' ||
      alias.captured || alias.writes.length || alias.reads.length!==1)continue;
    const ref=alias.reads[0]!, initial=s.values[0];
    if(ref.scope!==body || ref.declarationRoot)continue;
    const from=positions.get(s)??-1;
    const adjacent=from>=0 && positions.get(ref.statement)===from+1;
    if(seen ? seen.get(ref.node)!==1 || seen.get(initial)!==1 : !adjacent)continue;
    const owner=seen?byRead.get(initial):initializerOwners.get(s);
    // Substitution across a gap still requires an unambiguous spelling.
    // For adjacent direct siblings, no intervening declaration can rebind
    // the owner. The reference is in this frame, not under a nested shadow,
    // and local RHS expressions precede their declarations.
    if(!owner || owner.scope!==body || (!adjacent && spellings.get(owner.name)!==1) ||
      (owner.declaration.kind!=='local' && owner.declaration.kind!=='function-decl'))continue;
    if(owner.writes.length){
      // A forward-declared cell can be initialized by one earlier direct
      // store. It is immutable from the alias onward, including in nested
      // calls: no other store in this lexical activation can reach it.
      const write=owner.writes[0]!, store=write.statement;
      const before=positions.get(store)??-1;
      if(owner.writes.length!==1 || write.scope!==body || before<0 || before>=from ||
        store.kind!=='assign' || store.targets.length!==1 || store.targets[0]!==write.node ||
        store.values.length!==1)continue;
    }
    candidates.set(s,{node:ref.node,owner,consumer:ref.statement});
  }
  // Retain sources in an alias chain. No replacement can name a declaration
  // that another replacement removed.
  const retained=new Set([...candidates.values()].map(p=>p.owner.declaration));
  const replacements=new Map<Expression,Expression>(), removed=new Set<Statement>(), changed=new Map<Statement,Statement>();
  for(const [s,{node,owner,consumer}] of candidates) {
    if(retained.has(s))continue;
    const identifier:Expression={kind:'identifier',name:owner.name};
    if(seen)replacements.set(node,identifier);
    else {
      // With no global identity census, rewrite exactly one occurrence in
      // the adjacent statement's own expressions. Shared identifier nodes
      // in other statements or nested function scopes are not substituted.
      let edits=0;
      const replacement=mapStatementExpressions(consumer,e=>rewriteExpression(e,current=>{
        if(current!==node)return current;
        edits++;
        return identifier;
      }));
      if(edits!==1)continue;
      changed.set(consumer,replacement);
    }
    removed.add(s);
  }
  if(removed.size){
    const retainedStatements=body.statements.filter(s=>!removed.has(s));
    body.statements=seen?replaceReferences(retainedStatements,replacements):
      retainedStatements.map(s=>changed.get(s)??s);
  }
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
  const positions=new Map<Statement,number>();
  for(const [at,statement] of body.statements.entries()){
    positions.set(statement,positions.has(statement)?-1:at);
  }
  const targets=new Map<number,Map<Expression,number>>();
  const replacements=new Map<number,Map<number,Expression>>(), removed=new Set<number>();
  for(const binding of bindings) {
    const s=binding.declaration;
    if(binding.scope!==body || s.kind!=='local' || s.names.length!==1 ||
      s.types?.[0]!==undefined || s.values.length!==1 || binding.captured ||
      binding.writes.length || binding.reads.length!==1)continue;
    const row=s.values[0];
    if(row?.kind!=='table' || row.fields.length>16 ||
      !row.fields.every(f=>f.key===undefined && f.name===undefined && f.value.kind==='literal'))continue;
    const read=binding.reads[0]!, dest=read.statement;
    const from=positions.get(s)??-1,to=positions.get(dest)??-1;
    if(read.scope!==body || read.declarationRoot || from<0 || to<=from ||
      dest.kind!=='local' || dest.names.length!==1 || dest.values.length!==1 ||
      dest.values[0]?.kind!=='table')continue;
    let fields=targets.get(to);
    if(!fields) {
      fields=new Map();
      for(const [index,field] of dest.values[0].fields.entries()) {
        if(field && field.key===undefined && field.name===undefined && field.value.kind==='identifier')
          fields.set(field.value,fields.has(field.value)?-1:index);
      }
      targets.set(to,fields);
    }
    const field=fields.get(read.node)??-1;
    if(field<0)continue;
    let edits=replacements.get(to);
    if(!edits)replacements.set(to,edits=new Map());
    edits.set(field,row);
    removed.add(from);
  }
  // Substitute at the single proved statement and field positions, not
  // globally by object identity. Another subtree may share the identifier
  // object under a different lexical binding; its occurrence is untouched.
  if(removed.size)body.statements=body.statements.flatMap((s,at)=>{
    if(removed.has(at))return [];
    const edits=replacements.get(at);
    if(!edits || s.kind!=='local' || s.values[0]?.kind!=='table')return [s];
    const table=s.values[0];
    return [{...s,values:[{...table,fields:table.fields.map((field,index)=>{
      const value=edits.get(index);
      return value?{...field,value}:field;
    })}]}];
  });
}

function identifierOccurrences(body:Block, closed?:ReadonlySet<object>):Map<object,number>|undefined {
  const visits=new Map<object,number>();
  const pending:unknown[]=[body];
  let budget=500_000;
  while(pending.length){
    const node=pending.pop();
    if(!node||typeof node!=='object'||closed?.has(node))continue;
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
  const closed=new Set<Expression>();
  const candidates:{binding:LexicalBinding;declaration:Statement;value:number}[]=[];
  for(const binding of bindings){
    const declaration=binding.declaration;
    if(binding.scope!==body||declaration.kind!=='local'||declaration.names.length!==1||
       declaration.values.length!==1||declaration.types?.[0]!==undefined||
       binding.captured||binding.writes.length)continue;
    const initializer=declaration.values[0]!;
    const value=exactInteger(initializer,12);
    if(value===undefined)continue;
    closed.add(initializer);
    candidates.push({binding,declaration,value});
  }
  if(!candidates.length)return;
  // A proved closed numeric expression contains no identifier occurrences.
  // The same guard still counts the rest of the tree, including descendants
  // in other scopes where a shared identifier could resolve differently.
  const visits=identifierOccurrences(body,closed);
  if(!visits)return;
  for(const {binding,declaration,value} of candidates){
    if(binding.reads.some(r=>r.declarationRoot||visits.get(r.node)!==1))continue;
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
