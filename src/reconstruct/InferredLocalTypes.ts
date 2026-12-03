import {analyzeBindings} from '../analysis/Bindings.js';
import type {Chunk,Expression} from '../ast/Ast.js';

const primitives=new Set(['boolean','number','string','integer']);

/** An inferred local annotation describes the whole visible cell, not just
 * its first initializer. Keep the annotation only if every later definition
 * is independently known to stay in that domain. Native function parameter
 * tags and explicitly generated API contracts are not local declarations. */
export function reconcileWrittenLocalTypes(ast:Chunk):Chunk {
  function exactPrimitive(v:Expression|undefined):string|undefined {
    while(v?.kind==='paren')v=v.expression;
    if(v?.kind==='literal'&&v.value!==null){
      const t=typeof v.value;
      return t==='bigint'?'integer':t;
    }
    if(v?.kind==='unary'&&v.op==='not')return 'boolean';
    if(v?.kind==='binary'&&['==','~=','<','<=','>','>='].includes(v.op))return 'boolean';
    return undefined;
  }
  const {bindings}=analyzeBindings(ast.body);
  for(const binding of bindings){
    const d=binding.declaration,index=binding.declarationIndex;
    if(index===undefined||d.kind!=='local'||!d.types)continue;
    let value=d.values[index];
    while(value?.kind==='paren')value=value.expression;
    // A source variable initialized from a single property lookup is
    // already inferred by Luau's checker. The recovered property contract
    // is useful internally but looks like an authored cast at this site.
    // Constructors, service acquisitions, and native formals keep hints.
    if(value?.kind==='property'||value?.kind==='index'){
      d.types[index]=undefined;
      continue;
    }
    if(!binding.writes.length)continue;
    const type=d.types[index];
    if(!type||!primitives.has(type))continue;
    const stable=binding.writes.every(({node,statement})=>{
      if(statement.kind!=='assign')return false;
      const i=statement.targets.indexOf(node);
      // An open tuple or an absent operand is not a known scalar write.
      return i>=0&&exactPrimitive(statement.values[i])===type;
    });
    if(!stable)d.types[index]=undefined;
  }
  return ast;
}
