import type {Block,Chunk,Expression} from '../ast/Ast.js';
import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule} from '../decode/Prototype.js';
import {isValidIdentifier} from './Naming.js';

// A transformer can drop a debug range while leaving its former spelling in
// the bytecode pool. A free string alone cannot identify a binding. Intersect
// it with a lexical role from a real initializer, and leave ties untouched.
export function recoverDetachedLocalSpellings(ast:Chunk,module:BytecodeModule):Chunk {
  const shape=(s:string)=>s.replace(/_/g,'').toLowerCase();
  const retained=new Set<string>();
  const pool=new Set(module.strings.filter(s=>(s.length>=4||s==="i"||s==="idx"||s==="k"||s==="v"||s==="key"||s==="acc"||s==="sum")&&s.length<=80&&isValidIdentifier(s)));
  for(const p of module.prototypes){
    if(p.debugName)pool.delete(p.debugName);
    // Only question valid-looking labels when this prototype demonstrably
    // contains invalid ones. A label ending before any definition or use of
    // its non-parameter register cannot name a reconstructed live value.
    const invalidLabels=p.locals.some(local=>!isValidIdentifier(local.name));
    const earliest=new Map<number,number>();
    const openFrom=new Map<number,number>();
    if(invalidLabels)for(const ins of p.instructions){
      for(const slot of [...ins.defs,...ins.uses]){
        const pc=earliest.get(slot);
        if(pc===undefined||ins.pc<pc)earliest.set(slot,ins.pc);
      }
      if(ins.call?.resultCount==='multret'||ins.opcode===Opcode.GETVARARGS&&ins.b===0)
        openFrom.set(ins.a,Math.min(openFrom.get(ins.a)??Infinity,ins.pc));
    }
    const openAt:number[]=[];
    if(invalidLabels)for(let r=0;r<p.maxStackSize;r++)
      openAt[r]=Math.min(openFrom.get(r)??Infinity,openAt[r-1]??Infinity);
    for(const local of p.locals){
      const noLiveOrigin=invalidLabels&&local.register>=p.numParams&&
        (earliest.get(local.register)??Infinity)>=local.endPc&&
        (openAt[local.register]??0)>=local.endPc;
      if(!noLiveOrigin)pool.delete(local.name);
      if(isValidIdentifier(local.name))retained.add(local.name);
    }
    for(const name of p.upvalueNames)pool.delete(name);
    for(const c of p.constants){
      if(c.kind==='string')pool.delete(c.value);
      if(c.kind==='import')for(const part of c.path)pool.delete(part);
      if(c.kind==='classShape'){
        pool.delete(module.strings[c.classNameId-1]??'');
        for(const id of c.members)pool.delete(module.strings[id-1]??'');
      }
    }
  }
  for(const type of module.userdataTypes)pool.delete(type.name);
  if(!pool.size)return ast;
  const spellings=new Map<string,string|null>();
  for(const name of pool){
    const key=shape(name);
    spellings.set(key,spellings.has(key)?null:name);
  }

  const {bindings,globals,globalWrites}=analyzeBindings(ast.body);
  const owners=new Map<object,LexicalBinding|null>();
  const occupied=new Set([...globals,...bindings.map(b=>b.name),'self']);
  for(const b of bindings)for(const {node} of [...b.reads,...b.writes])
    owners.set(node,owners.has(node)&&owners.get(node)!==b?null:b);

  const text=(e:Expression|undefined)=>e?.kind==='literal'&&typeof e.value==='string'?e.value:undefined;
  function role(e:Expression):string|undefined{
    while(e.kind==='paren')e=e.expression;
    if(e.kind==='method-call'&&e.name==='GetService'&&e.args.length===1&&e.object.kind==='identifier'&&
       e.object.name==='game'&&!owners.has(e.object)&&!globalWrites.has('game'))return text(e.args[0]);
    if(e.kind==='method-call'&&['FindFirstChild','WaitForChild'].includes(e.name)&&e.args.length>=1)
      return text(e.args[0]);
    if(e.kind==='call'&&e.callee.kind==='identifier'&&e.callee.name==='require'&&e.args.length===1&&
       !owners.has(e.callee)&&!globalWrites.has('require')){
      const input=e.args[0]!;
      if(input.kind==='property')return input.name;
      if(input.kind==='index')return text(input.key);
    }
    if(e.kind==='property')return e.name;
    if(e.kind==='index')return text(e.key);
    if(e.kind==='unary'&&e.op==='#'&&e.argument.kind==='identifier'&&owners.get(e.argument))
      return e.argument.name+'Length';
  }
  function qualifiedField(e:Expression):string|undefined {
    while(e.kind==='paren')e=e.expression;
    const parts:string[]=[];
    while(e.kind==='property'||e.kind==='index'){
      if(parts.length===2)return;
      const part=e.kind==='property'?e.name:text(e.key);
      if(!part||!isValidIdentifier(part))return;
      parts.unshift(part);
      e=e.kind==='property'?e.object:e.table;
    }
    if(!parts.length||e.kind!=='identifier'||owners.has(e)||globalWrites.has(e.name)||
      !['table','string','math','buffer','utf8','bit32','coroutine','task','Vector3','CFrame','Instance'].includes(e.name))return;
    return e.name+'_'+parts.join('_');
  }
  const loopBlocks=new Set<Block>();
  const work:unknown[]=[ast.body];
  for(let fuel=160_000;work.length&&fuel>0;--fuel){
    const node=work.pop();
    if(!node||typeof node!=='object')continue;
    const record=node as {kind?:string;body?:Block};
    if(record.body&&['numeric-for','generic-for','while','repeat'].includes(record.kind??''))loopBlocks.add(record.body);
    work.push(...Object.values(node));
  }
  if(work.length)return ast;
  function isAdditiveWrite(b:LexicalBinding, ref:LexicalBinding['writes'][number]):boolean{
    const {node,statement}=ref;
    if(ref.declarationRoot||owners.get(node)!==b)return false;
    if(statement.kind==='compound-assign')return statement.op==='+'&&statement.target===node;
    if(statement.kind!=='assign'||statement.targets.length!==1||statement.targets[0]!==node||statement.values.length!==1)return false;
    const value=statement.values[0]!;
    return value.kind==='binary'&&value.op==='+'&&owners.get(value.left)===b;
  }
  const eligible=new Map<string,LexicalBinding|null>();
  for(const b of bindings){
    const d=b.declaration;
    // In the bytecode, the numeric FOR owns one immutable induction cell.
    // Restore a conventional short spelling only when exactly one detached
    // candidate and one eligible loop agree; do not invent counters.
    if(d.kind==='numeric-for'){
      if(!/^index\d*$/.test(b.name)||retained.has(b.name)||b.captured||b.writes.length||
        !b.reads.length||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
      const variants=['i','idx'].filter(name=>pool.has(name)&&!occupied.has(name));
      if(variants.length===1&&!pool.has('index')){
        const name=variants[0]!;
        eligible.set(name,eligible.has(name)?null:b);
      }
      continue;
    }
    if(d.kind==='generic-for'){
      const iter=d.iterators[0],slot=b.declarationIndex;
      if(d.iterators.length!==1||iter?.kind!=='call'||iter.open||iter.args.length!==1||
        iter.callee.kind!=='identifier'||owners.has(iter.callee)||globalWrites.has(iter.callee.name)||
        !['pairs','ipairs'].includes(iter.callee.name)||slot===undefined||slot>1||
        retained.has(b.name)||b.captured||b.writes.length||!b.reads.length||
        b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
      const isIndex=slot===0&&iter.callee.name==='ipairs';
      const long=slot===1?'value':isIndex?'index':'key';
      const short=slot===1?'v':isIndex?'i':'k';
      const fallback=slot===1?/^(?:value|item|entry)\d*$/:isIndex?/^index\d*$/:/^(?:key|list|item|entry)\d*$/;
      if(!fallback.test(b.name)||pool.has(long)||!pool.has(short)||occupied.has(short))continue;
      eligible.set(short,eligible.has(short)?null:b);
      continue;
    }
    if(d.kind==='local'&&d.names.length===1&&d.values.length===1&&
      d.values[0]?.kind==='literal'&&d.values[0].value===0&&
      /^(?:value|result|total|sum|count|accumulator)\d*$/.test(b.name)&&!retained.has(b.name)&&
      !pool.has(b.name)&&!b.captured&&b.writes.length&&b.reads.length&&
      b.reads.every(r=>!r.declarationRoot&&owners.get(r.node)===b)&&
      b.writes.every(r=>isAdditiveWrite(b,r))&&b.writes.some(r=>loopBlocks.has(r.scope))&&
      b.reads.some(r=>r.scope===b.scope&&(r.statement.kind==='return'||r.statement.kind==='expression-stmt'))){
      const possible=['acc','sum','total','accumulator'].filter(name=>pool.has(name)&&!occupied.has(name));
      if(possible.length===1){
        const name=possible[0]!;
        eligible.set(name,eligible.has(name)?null:b);
        continue;
      }
    }
    const slot=b.declarationIndex;
    if(d.kind!=='local'||d.names.length!==d.values.length||slot===undefined||
      d.names[slot]!==b.name||!d.values[slot]||b.writes.length||
      !b.reads.length||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    // An intact lexical debug declaration wins over a detached spelling.
    // Parallel AST declarations need not have one per-slot debug annotation.
    if(d.definition?.debugName!==undefined&&isValidIdentifier(d.definition.debugName)||
      d.names.length>1&&retained.has(b.name))continue;
    const hint=role(d.values[slot]!);
    if(!hint)continue;
    const qualified=qualifiedField(d.values[slot]!);
    const direct=spellings.get(shape(hint));
    const prefixed=qualified?spellings.get(shape(qualified)):undefined;
    // An already inferred exact shape can disambiguate; otherwise an
    // unqualified and qualified spelling are equally plausible.
    if(direct&&prefixed&&direct!==prefixed&&shape(b.name)!==shape(hint)&&shape(b.name)!==shape(qualified!))continue;
    const useQualified=qualified&&prefixed&&
      (shape(b.name)===shape(qualified)||(direct===undefined&&shape(b.name)===shape(hint)));
    const replacement=useQualified?prefixed:direct;
    if(!replacement||occupied.has(replacement))continue;
    if(!useQualified&&shape(b.name)!==shape(hint)&&!/^(?:p|arg|val|value|result|tmp|r|item|list|data|length|size|count)\d*$/.test(b.name))continue;
    eligible.set(replacement,eligible.has(replacement)?null:b);
  }
  if(!eligible.size)return ast;
  const pending:unknown[]=[ast];
  const typeWords=new Set<string>();
  for(let fuel=160_000;pending.length&&fuel>0;--fuel){
    const value=pending.pop();
    if(!value||typeof value!=='object')continue;
    for(const [key,child] of Object.entries(value)){
      if(['types','paramTypes','varargType','returnType','genericParams'].includes(key)){
        for(const type of Array.isArray(child)?child:[child])
          if(typeof type==='string')for(const word of type.match(/[A-Za-z_]\w*/g)??[])typeWords.add(word);
      }else pending.push(child);
    }
  }
  if(pending.length)return ast;
  const renamed=new Map<object,object>();
  const loops: Array<[Extract<LexicalBinding['declaration'],{kind:'numeric-for'}>, string]>=[];
  for(const [name,b] of eligible){
    if(!b||typeWords.has(name)||typeWords.has(b.name))continue;
    if(b.declaration.kind==='numeric-for')loops.push([b.declaration,name]);
    else if((b.declaration.kind==='local'||b.declaration.kind==='generic-for')&&b.declarationIndex!==undefined){
      const old=b.declaration.names;
      const next=(renamed.get(old) as string[]|undefined)??old.slice();
      next[b.declarationIndex]=name;
      renamed.set(old,next);
    }else continue;
    for(const {node} of [...b.reads,...b.writes])renamed.set(node,{...node,name});
  }
  // Bindings arrive in lexical preorder. Update nested loops before
  // rewriting their parent, so an outer declaration cannot hide an edit.
  for(const [loop,name] of loops.reverse())renamed.set(loop,{...replaceReferences(loop,renamed),name});
  return renamed.size?replaceReferences(ast,renamed):ast;
}
