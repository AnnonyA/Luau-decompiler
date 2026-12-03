import {analyzeBindings} from "../analysis/Bindings.js";
import {block,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

const unparen=(e:Expression):Expression=>{while(e.kind==="paren")e=e.expression;return e;};

/** Restore a completed short native local scope around its sole call.
 * The raw local range, exact defining call and consumed slot all agree.
 * No values are moved, and no lexical reference may escape the new block. */
export function recoverNativeCallScopes(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const proto=raw.prototypes[raw.mainProtoId];
  if(!proto?.lineInfo||!proto.locals.length)return ast;
  const statements=ast.body.statements,{bindings}=analyzeBindings(ast.body);
  const owners=new Map(bindings.filter(b=>b.scope===ast.body&&b.declaration.kind==="local"&&b.declaration.names.length===1)
    .map(b=>[b.declaration,b]));
  const positions=new Map(proto.instructions.map((i,n)=>[i.pc,n]));
  const nativePcs=new Map(module.prototypes[proto.id]?.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const result:Statement[]=[];
  for(let n=0;n<statements.length;n++){
    const declaration=statements[n]!,effect=statements[n+1];
    const binding=owners.get(declaration);
    if(declaration.kind==="local"&&declaration.values.length===1&&binding&&!binding.captured&&
      binding.writes.length===0&&binding.reads.length===1&&binding.reads[0]!.statement===effect&&
      effect?.kind==="expression-stmt"&&statements[n+2]&&statements[n+2]!.kind!=="return"){
      const initial=unparen(declaration.values[0]!),use=unparen(effect.expression),origin=declaration.definition;
      if(initial.kind==="call"&&!initial.open&&origin?.prototypeId===proto.id&&origin.debugName===binding.name&&
        initial.evaluation?.ownerProtoId===proto.id&&nativePcs.get(initial.evaluation.pc)===origin.pc&&
        use.kind==="call"&&!use.open&&use.args.length===1&&use.args[0]===binding.reads[0]!.node&&
        use.evaluation?.ownerProtoId===proto.id){
        const start=positions.get(origin.pc),endPc=nativePcs.get(use.evaluation.pc);
        const end=endPc===undefined?undefined:positions.get(endPc);
        const define=start===undefined?undefined:proto.instructions[start];
        const call=end===undefined?undefined:proto.instructions[end];
        const copy=end===undefined?undefined:proto.instructions[end-1];
        if(start!==undefined&&end!==undefined&&end===start+3&&define?.opcode===Opcode.CALL&&
          define.a===origin.register&&define.c===2&&define.b>0&&copy?.opcode===Opcode.MOVE&&
          copy.b===origin.register&&call?.opcode===Opcode.CALL&&call.b===2&&call.c===1&&copy.a===call.a+1&&
          call.a!==origin.register){
          const target=proto.instructions[start+1],next=proto.instructions[end+1];
          const initLine=lineAt(proto,define.pc),lastLine=lineAt(proto,call.pc);
          const range=proto.locals.filter(x=>x.register===origin.register&&x.name===binding.name&&
            x.startPc===define.pc+define.width&&x.endPc===call.pc+call.width);
          if(range.length===1&&initLine!==undefined&&lastLine!==undefined&&initLine<lastLine&&
            target?.opcode===Opcode.GETTABLEKS&&target.a===call.a&&target.b!==origin.register&&
            lineAt(proto,target.pc)===lastLine&&lineAt(proto,copy.pc)===lastLine&&next&&
            next.opcode!==Opcode.RETURN&&(lineAt(proto,next.pc)??lastLine)>lastLine&&
            !proto.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>=define.pc&&i.jumpTarget<=call.pc)){
            result.push({kind:"do",body:block([declaration,effect])});n++;continue;
          }
        }
      }
    }
    result.push(declaration);
  }
  return result.length===statements.length?ast:{...ast,body:{...ast.body,statements:result}};
}
