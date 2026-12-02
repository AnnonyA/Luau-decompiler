import {analyzeBindings,type Reference} from '../analysis/Bindings.js';
import type {Chunk} from '../ast/Ast.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule} from '../decode/Prototype.js';
import {isValidIdentifier} from './Naming.js';

/** Table debug ranges open after the initializer's final field store, not
 * after allocation. Reclaim an exact root export name only for that same
 * native return register and a single, linear initializer lifetime. */
export function restoreReturnedNativeRecordName(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const end=ast.body.statements.at(-1);
  if(end?.kind!=='return'||end.values.length!==1||end.values[0]?.kind!=='identifier'||
    !/^(?:module|data|record|tbl|result)\d*$/.test(end.values[0].name))return ast;
  const value=end.values[0];
  const site=end.nativeReturn;
  if(!site||site.prototypeId!==raw.mainProtoId)return ast;
  const proto=raw.prototypes[site.prototypeId];
  const at=module.prototypes[site.prototypeId]?.instructions.find(i=>i.pc===site.pc);
  const exit=at&&proto?.instructions.find(i=>i.pc===(at.originalPc??at.pc));
  if(!proto?.lineInfo||!exit||exit.opcode!==Opcode.RETURN||exit.b!==2)return ast;
  const locals=proto.locals.filter(l=>l.register===exit.a&&l.startPc<=exit.pc&&l.endPc>exit.pc);
  if(locals.length!==1)return ast;
  const label=locals[0]!;
  if(!isValidIdentifier(label.name)||label.name===value.name||label.endPc!==exit.pc+exit.width)return ast;
  const previous=proto.instructions.filter(i=>i.pc<exit.pc);
  let writer=previous.length-1;
  while(writer>=0&&!previous[writer]!.defs.includes(exit.a))writer--;
  if(writer<0)return ast;
  const allocation=previous[writer]!;
  if(allocation.opcode!==Opcode.DUPTABLE&&allocation.opcode!==Opcode.NEWTABLE)return ast;
  const finalStore=previous.find(i=>i.pc+i.width===label.startPc);
  if(!finalStore|| finalStore.pc<=allocation.pc||![Opcode.SETTABLEKS,Opcode.SETTABLE,Opcode.SETTABLEN].includes(finalStore.opcode)||finalStore.b!==exit.a||
    previous.slice(writer+1).some(i=>i.jumpTarget!==undefined||i.opcode===Opcode.RETURN))return ast;

  const baseline=analyzeBindings(ast.body);
  if(baseline.globals.has(label.name))return ast;
  const target=baseline.bindings.find(b=>b.reads.some(r=>r.node===value));
  const decl=target?.declaration;
  if(!target||target.scope!==ast.body||target.captured||target.writes.length||
     decl?.kind!=='local'||decl.names.length!==1||decl.values.length!==1||
     decl.values[0]?.kind!=='table'||decl.definition?.debugName&&decl.definition.debugName!==label.name)return ast;
  const write=(name:string)=>{
    decl.names[0]=name;
    for(const ref of target.reads){
      if(ref.declarationRoot&&ref.statement.kind==='function-decl'){
        const split=ref.statement.name.search(/[.:]/);
        ref.statement.name=name+(split>=0?ref.statement.name.slice(split):'');
      }else ref.node.name=name;
    }
  };
  write(label.name);
  const after=analyzeBindings(ast.body);
  const key=(ref:Reference)=>ref.declarationRoot?ref.statement:ref.node;
  const equal=after.bindings.length===baseline.bindings.length&&after.globals.size===baseline.globals.size&&
    [...baseline.globals].every(g=>after.globals.has(g))&&baseline.bindings.every((b,i)=>{
      const same=after.bindings[i]!;
      return b.scope===same.scope&&b.declaration===same.declaration&&b.declarationIndex===same.declarationIndex&&
         b.captured===same.captured&&b.reads.length===same.reads.length&&b.writes.length===same.writes.length&&
         b.reads.every((r,j)=>key(r)===key(same.reads[j]!))&&b.writes.every((r,j)=>key(r)===key(same.writes[j]!));
    });
  if(!equal)write(target.name);
  return ast;
}
