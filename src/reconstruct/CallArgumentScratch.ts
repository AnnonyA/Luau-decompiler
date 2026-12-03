import {analyzeBindings} from '../analysis/Bindings.js';
import type {Chunk, Expression, Statement} from '../ast/Ast.js';
import type {BytecodeModule} from '../decode/Prototype.js';

/** Fold reused booleans into a consumer's first argument when its callee was
 * already materialized. The only evaluation crossed is an inert local read;
 * never move the predicate across a fresh global lookup or table access. */
export function recoverCallArgumentScratch(ast:Chunk,module:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  if(bindings.length>1500)return ast;
  const owners=new Map<object,typeof bindings[number]>();
  for(const b of bindings)for(const ref of [...b.reads,...b.writes])owners.set(ref.node,b);
  const comparison=(e:Expression|undefined):boolean=>{
    if(e?.kind!=='binary'||(e.op!=='=='&&e.op!=='~='))return false;
    return e.left.kind==='call'&&e.right.kind==='literal'&&typeof e.right.value==='string';
  };
  let remaining=32;
  for(const b of bindings){
    const declaration=b.declaration;
    if(remaining<=0)break;
    if(b.captured||declaration.kind!=='local'||declaration.names.length!==1||declaration.values.length!==1||
        declaration.debugDeclaration||!declaration.definition||declaration.definition.debugName||
        !b.writes.length||b.writes.length+1!==b.reads.length||!comparison(declaration.values[0]))continue;
    const {prototypeId,pc,register}=declaration.definition;
    const parent=module.prototypes[prototypeId];
    if(!parent||!parent.lineInfo||parent.locals.some(l=>l.register===register&&l.startPc<=pc&&l.endPc>pc))continue;
    const scope=b.scope.statements;
    const writes:Statement[]=[declaration,...b.writes.map(r=>r.statement)];
    const replace:Array<{write:Statement;args:Expression[];value:Expression}>=[];
    let valid=true;
    for(const write of writes){
      const writeIndex=scope.indexOf(write);
      const next=scope[writeIndex+1];
      if(writeIndex<0||next?.kind!=='expression-stmt'||next.expression.kind!=='call'){valid=false;break;}
      const call=next.expression;
      const callee=call.callee.kind==='identifier'?owners.get(call.callee):undefined;
      // Only an already existing lexical alias, with a fixed local callee
      // and no capture or writes. Prefix evaluation is now still inert.
      const prior=callee&&scope.findIndex(statement=>statement===callee.declaration);
      const value=write.kind==='local'&&write===declaration?write.values[0]:
        write.kind==='assign'&&write.targets.length===1&&write.values.length===1&&owners.get(write.targets[0]!)===b?write.values[0]:undefined;
      if(!callee||callee===b||callee.captured||callee.writes.length||prior===undefined||prior<0||prior>=writeIndex||
        call.evaluation?.ownerProtoId!==prototypeId||call.evaluation.pc<=pc||
        parent.locals.some(l=>l.register===register&&l.startPc<=call.evaluation!.pc&&l.endPc>pc)||
        call.open||!call.args[0]||owners.get(call.args[0])!==b||
        !b.reads.some(r=>r.scope===b.scope&&r.node===call.args[0])||!value||!comparison(value)){valid=false;break;}
      replace.push({write,args:call.args,value});
    }
    // All uses must be represented one-for-one, not touched by callbacks or
    // another expression in an argument position.
    if(!valid||replace.length!==b.reads.length||new Set(replace.map(x=>x.args[0])).size!==b.reads.length)continue;
    for(const entry of replace)entry.args[0]=entry.value;
    for(let i=scope.length-1;i>=0;i--)if(writes.includes(scope[i]!))scope.splice(i,1);
    remaining--;
  }
  return ast;
}
