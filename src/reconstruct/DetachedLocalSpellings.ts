import type {Chunk,Expression} from '../ast/Ast.js';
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
  const pool=new Set(module.strings.filter(s=>s.length>=4&&s.length<=80&&isValidIdentifier(s)));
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
  const eligible=new Map<string,LexicalBinding|null>();
  for(const b of bindings){
    const d=b.declaration;
    // An iterator or update pattern identifies a data-flow role, not the
    // owner of a detached name. Only corroborated initializer roles apply.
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
  for(const [name,b] of eligible){
    if(!b||typeWords.has(name)||typeWords.has(b.name))continue;
    if(b.declaration.kind==='local'&&b.declarationIndex!==undefined){
      const old=b.declaration.names;
      const next=(renamed.get(old) as string[]|undefined)??old.slice();
      next[b.declarationIndex]=name;
      renamed.set(old,next);
    }else continue;
    for(const {node} of [...b.reads,...b.writes])renamed.set(node,{...node,name});
  }
  return renamed.size?replaceReferences(ast,renamed):ast;
}
