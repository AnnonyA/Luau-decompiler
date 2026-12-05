import type {Chunk,LocalDeclaration,Statement} from '../ast/Ast.js';
import {rewriteBlocks} from '../ast/AstWalk.js';
import type {DecodedInstruction} from '../decode/DecodedInstruction.js';
import {Opcode as Op} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule,type Prototype} from '../decode/Prototype.js';

interface Site {proto:Prototype; instruction:DecodedInstruction; line:number}
interface State {byPc:Map<number,DecodedInstruction>; normalizedPc:Map<number,number>; jumpTargets:Set<number>}

function literalMatches(decl:LocalDeclaration,p:Prototype,i:DecodedInstruction):boolean {
  const v=decl.values[0];
  if(v?.kind!=='literal'||i.defs.length!==1||i.defs[0]!==i.a)return false;
  if(i.opcode===Op.LOADN)return typeof v.value==='number'&&Object.is(v.value,i.d);
  if(i.opcode===Op.LOADNIL)return v.value===null;
  if(i.opcode===Op.LOADB)return i.c===0&&(i.b===0||i.b===1)&&v.value===(i.b===1);
  if(i.opcode!==Op.LOADK&&i.opcode!==Op.LOADKX)return false;
  const k=p.constants[i.constantIndex??i.d];
  return (k?.kind==='string'||k?.kind==='number')&&Object.is(v.value,k.value);
}

/** At debug level 1, adjacent primitive loads on one native line can be
 * presented as a declaration packet. This is a source-layout heuristic, not
 * evidence that identical-line semicolons existed or didn't exist. A packet
 * needs exact dedicated registers; no initializer can read, call, or escape. */
export function groupNativeScalarLinePackets(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.lineInfo&&!p.locals.length))return ast;
  const owners=new Map<number,State>();
  const cache=new Map<Statement,Site|undefined>();
  function lookup(s:Statement):Site|undefined {
    if(cache.has(s))return cache.get(s);
    let found:Site|undefined;
    if(s.kind==='local'&&s.names.length===1&&s.values.length===1&&!s.debugDeclaration&&!s.slotDefinitions&&
       s.definition&&!s.definition.debugName&&s.values[0]?.kind==='literal'){
      const def=s.definition,p=raw.prototypes[def.prototypeId],np=normalized.prototypes[def.prototypeId];
      if(p?.lineInfo&&p.locals.length===0&&p.instructions.length<=18_000&&np){
        let state=owners.get(p.id);
        if(!state){
          state={byPc:new Map(p.instructions.map(i=>[i.pc,i])),
            normalizedPc:new Map(np.instructions.map(i=>[i.pc,i.originalPc??i.pc])),
            jumpTargets:new Set(p.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]))};
          owners.set(p.id,state);
        }
        const original=state.normalizedPc.get(def.pc);
        const instruction=original===undefined?undefined:state.byPc.get(original);
        const line=instruction&&lineAt(p,instruction.pc);
        if(instruction&&line!==undefined&&line>0&&instruction.a===def.register&&
           !state.jumpTargets.has(instruction.pc)&&literalMatches(s,p,instruction)) found={proto:p,instruction,line};
      }
    }
    cache.set(s,found);
    return found;
  }
  let changed=false;
  const body=rewriteBlocks(ast.body,b=>{
    const result:Statement[]=[];
    for(let i=0;i<b.statements.length;){
      const first=b.statements[i]!,site=lookup(first);
      if(!site||first.kind!=='local'){result.push(first);i++;continue;}
      const group:LocalDeclaration[]=[first],names=new Set(first.names);
      let next=i+1,previous=site;
      for(;next<b.statements.length;next++){
        const candidate=b.statements[next]!,s=lookup(candidate);
        if(!s||candidate.kind!=='local'||s.proto!==site.proto||s.line!==site.line||
          s.instruction.pc!==previous.instruction.pc+previous.instruction.width||
          s.instruction.a!==previous.instruction.a+1||names.has(candidate.names[0]!))break;
        group.push(candidate);names.add(candidate.names[0]!);previous=s;
      }
      if(group.length>=3&&group.length<=24){
        result.push({...first,names:group.map(s=>s.names[0]!),values:group.map(s=>s.values[0]!),
          slotDefinitions:group.map(s=>s.definition),
          ...(group.some(s=>s.types) ? {types:group.map(s=>s.types?.[0])} : {})});
        changed=true;
      }else result.push(...group);
      i=next;
    }
    return result.length===b.statements.length?b:{...b,statements:result};
  });
  return changed?{...ast,body}:ast;
}
