import type {Chunk,Expression} from '../ast/Ast.js';
import {analyzeBindings,replaceReferences,type LexicalBinding} from '../analysis/Bindings.js';
import type {BytecodeModule} from '../decode/Prototype.js';
import {isValidIdentifier} from './Naming.js';

// A transformer can drop a debug range while leaving its former spelling in
// the bytecode pool. A free string alone cannot identify a binding. Intersect
// it with a lexical role from a real initializer, and leave ties untouched.
export function recoverDetachedLocalSpellings(ast:Chunk,module:BytecodeModule):Chunk {
  const shape=(s:string)=>s.replace(/_/g,'').toLowerCase();
  const pool=new Set(module.strings.filter(s=>s.length>=4&&s.length<=80&&isValidIdentifier(s)));
  for(const p of module.prototypes){
    if(p.debugName)pool.delete(p.debugName);
    for(const local of p.locals)pool.delete(local.name);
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
  const eligible=new Map<string,LexicalBinding|null>();
  for(const b of bindings){
    const d=b.declaration;
    if(d.kind!=='local'||d.names.length!==1||d.values.length!==1||b.writes.length||
      !b.reads.length||b.reads.some(r=>r.declarationRoot||owners.get(r.node)!==b))continue;
    // An intact lexical debug declaration wins over a detached spelling.
    if(d.definition?.debugName!==undefined&&isValidIdentifier(d.definition.debugName))continue;
    const hint=role(d.values[0]!);
    if(!hint)continue;
    const replacement=spellings.get(shape(hint));
    if(!replacement||occupied.has(replacement))continue;
    if(shape(b.name)!==shape(hint)&&!/^(?:p|arg|val|value|result|tmp|r|item|list|data|length|size|count)\d*$/.test(b.name))continue;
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
    if(!b||b.declaration.kind!=='local'||typeWords.has(name)||typeWords.has(b.name))continue;
    renamed.set(b.declaration.names,[name]);
    for(const {node} of b.reads)renamed.set(node,{...node,name});
  }
  return renamed.size?replaceReferences(ast,renamed):ast;
}
