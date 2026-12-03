import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {CallExpression,Chunk,Expression,Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {isFastCall,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

/** An adjacent single-use callee temporary need not be named when the
 * native global lookup was already at the start of the call expression.
 * The parenthesized callee forces an ordinary call (not FASTCALL), preserving
 * the lookup before argument effects even if the builtin is replaced. */
export function recoverInlineNativeCallees(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const {bindings}=analyzeBindings(ast.body);
  const localOwners=new Map<object,LexicalBinding>();
  const lexicalReads=new Set<object>();
  for(const b of bindings){
    if(b.declaration.kind==="local"&&b.declaration.names.length===1)localOwners.set(b.declaration,b);
    for(const r of b.reads)lexicalReads.add(r.node);
  }
  const supportedCall=(s:Statement|undefined):CallExpression|undefined=>{
    let value:Expression|undefined;
    if(s?.kind==="expression-stmt")value=s.expression;
    else if(s?.kind==="local"&&s.values.length===1)value=s.values[0];
    else if(s?.kind==="return"&&s.values.length===1)value=s.values[0];
    return value?.kind==="call"?value:undefined;
  };
  const rawIndices=new Map<number,Map<number,number>>();
  const body=rewriteBlocks(ast.body,b=>{
    const statements:Statement[]=[];
    for(let i=0;i<b.statements.length;i++){
      const declaration=b.statements[i]!;
      const statement=b.statements[i+1],call=supportedCall(statement);
      if(declaration.kind==="local"&&declaration.names.length===1&&declaration.values.length===1&&
        !declaration.debugDeclaration&&declaration.definition&&!declaration.definition.debugName&&
        !declaration.slotDefinitions&&call?.callee.kind==="identifier"&&
        declaration.values[0]?.kind==="identifier"&&!lexicalReads.has(declaration.values[0])){
        const owner=localOwners.get(declaration),source=declaration.values[0],def=declaration.definition,site=call.evaluation;
        if(owner&&!owner.captured&&!owner.writes.length&&owner.reads.length===1&&owner.reads[0]!.node===call.callee&&
          site?.ownerProtoId===def.prototypeId){
          const p=raw.prototypes[def.prototypeId],np=module.prototypes[def.prototypeId];
          const callAt=np?.instructions.find(x=>x.pc===site.pc);
          let index=rawIndices.get(def.prototypeId);
          if(!index&&p){index=new Map(p.instructions.map((x,n)=>[x.pc,n]));rawIndices.set(def.prototypeId,index);}
          const from=index?.get(def.pc),to=callAt&&index?.get(callAt.originalPc??callAt.pc);
          if(p&&from!==undefined&&to!==undefined&&to>from&&to-from<=128){
            const get=p.instructions[from],invoke=p.instructions[to];
            const name=get?.constantIndex===undefined?undefined:p.constants[get.constantIndex];
            const ordinary=invoke?.opcode===Opcode.CALL||invoke?.opcode===Opcode.CALLFB;
            if(get?.opcode===Opcode.GETGLOBAL&&get.a===def.register&&name?.kind==="string"&&name.value===source.name&&
              ordinary&&invoke.a===def.register&&lineAt(p,get.pc)!==undefined&&lineAt(p,get.pc)===lineAt(p,invoke.pc)&&
              !p.locals.some(l=>l.register===def.register&&l.startPc<=invoke.pc&&l.endPc>get.pc)&&
              !p.instructions.slice(from+1,to).some(insn=>insn.defs.includes(def.register)||
                insn.uses.includes(def.register)||insn.opcode===Opcode.RETURN||
                isFastCall(insn.opcode)&&insn.jumpTarget===invoke.pc+invoke.width)){
              const rewritten:Expression={...call,callee:{kind:"paren",expression:source}};
              if(statement?.kind==="expression-stmt")statements.push({...statement,expression:rewritten});
              else if(statement?.kind==="local"||statement?.kind==="return")statements.push({...statement,values:[rewritten]});
              i++;
              continue;
            }
          }
        }
      }
      statements.push(declaration);
    }
    return statements.length===b.statements.length?b:{...b,statements};
  });
  return body===ast.body?ast:{...ast,body};
}
