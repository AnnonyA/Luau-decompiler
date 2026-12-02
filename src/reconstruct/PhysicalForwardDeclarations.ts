import {analyzeBindings} from "../analysis/Bindings.js";
import {block,ident,type Chunk,type Statement} from "../ast/Ast.js";
import {rewriteBlocks} from "../ast/AstWalk.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";

/** Preserve the native distinction between a truly written closure
 * binding and an immutable initializer a compiler can later inline. */
export function restorePhysicalForwardDeclarations(ast:Chunk,mod:BytecodeModule):Chunk{
  const sites=new Map<number,Map<number,"debug"|"captured">>();
  function get(id:number){
    const prior=sites.get(id);if(prior)return prior;
    const answer=new Map<number,"debug"|"captured">();sites.set(id,answer);
    const p=mod.prototypes[id];if(!p)return answer;
    const raw=normalizationSource(p),ops=raw.instructions;
    if(!raw.lineInfo)return answer;
    const positions=new Map(ops.map((op,i)=>[op.pc,i]));
    const targets=new Set(ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]));
    const debug=new Map<string,(typeof raw.locals)[number]|null>();
    for(const local of raw.locals){
      const key=local.startPc+":"+local.register;
      debug.set(key,debug.has(key)?null:local);
    }
    for(const op of p.instructions){
      if(op.opcode!==Opcode.NEWCLOSURE)continue;
      const index=positions.get(op.originalPc??op.pc);
      if(index===undefined||index===0)continue;
      const create=ops[index]!,nil=ops[index-1]!;
      if(create.opcode!==Opcode.NEWCLOSURE||nil.opcode!==Opcode.LOADNIL||nil.a!==create.a||
         nil.pc+nil.width!==create.pc||targets.has(create.pc))continue;
      const left=lineAt(raw,nil.pc),right=lineAt(raw,create.pc);
      if(left===undefined||right===undefined||left>=right)continue;
      const slot=debug.get(create.pc+":"+create.a);
      if(slot&&slot.endPc>create.pc+create.width){answer.set(op.pc,"debug");continue;}
      if(raw.locals.length)continue;
      let past=false;
      for(let j=index+1;j<Math.min(index+150,ops.length);j++){
        const next=ops[j]!;
        if(targets.has(next.pc)||next.jumpTarget!==undefined||next.opcode===Opcode.RETURN||
           next.opcode===Opcode.CLOSEUPVALS&&next.a<=create.a||next.defs.includes(create.a))break;
        if(past&&next.capture?.type===CaptureType.REF&&next.capture.source===create.a){
          answer.set(op.pc,"captured");break;
        }
        if(next.opcode!==Opcode.CAPTURE)past=true;
      }
    }
    return answer;
  }
  const {bindings}=analyzeBindings(ast.body);
  const eligible=new Map(bindings.filter(b=>b.declaration.kind==="local"&&b.declaration.names.length===1&&!b.writes.length)
    .map(b=>[b.declaration,b] as const));
  const body=rewriteBlocks(ast.body,b=>{
    let changed=false;
    const statements:Statement[]=[];
    for(const s of b.statements){
      if(s.kind!=="local"||s.names.length!==1||s.values.length!==1||!eligible.has(s)){
        statements.push(s);continue;
      }
      const fn=s.values[0]!,name=s.names[0]!;
      if(fn.kind!=="function-expr"||fn.debugName!==undefined||fn.closureIdentity||!fn.creationSite){
        statements.push(s);continue;
      }
      const proof=get(fn.creationSite.ownerProtoId).get(fn.creationSite.pc);
      if(!proof||proof==="captured"&&!eligible.get(s)!.captured||
         analyzeBindings(block([{kind:"expression-stmt",expression:fn}])).globals.has(name)){
        statements.push(s);continue;
      }
      statements.push({...s,values:[]},{kind:"assign",targets:[ident(name)],values:[fn]});
      changed=true;
    }
    return changed?{...b,statements}:b;
  });
  return body===ast.body?ast:{...ast,body};
}
