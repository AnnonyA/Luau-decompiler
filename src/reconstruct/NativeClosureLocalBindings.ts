import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Recover one local function declaration when the native debug scope begins
 * at the closure/capture boundary, not at an earlier reserved nil cell. */
export function recoverNativeClosureLocalBindings(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  if(!raw.prototypes.some(p=>p.locals.length&&p.instructions.some(i=>i.opcode===Opcode.NEWCLOSURE)))return ast;
  const {bindings}=analyzeBindings(ast.body);
  for(const b of bindings){
    const decl=b.declaration;
    if(decl.kind!=="local"||decl.names.length!==1||decl.values.length||decl.types?.some(Boolean)||
      decl.debugDeclaration||decl.slotDefinitions||decl.definition||!isValidIdentifier(b.name)||
      b.writes.length!==1||b.declarationIndex!==0)continue;
    const body=b.scope.statements,at=body.indexOf(decl),write=b.writes[0]!,stmt=body[at+1];
    if(at<0||!stmt||write.scope!==b.scope||write.statement!==stmt||stmt.kind!=="assign"||
      stmt.targets.length!==1||stmt.targets[0]!==write.node||stmt.values.length!==1)continue;
    const expr=stmt.values[0];
    if(expr?.kind!=="function-expr"||expr.debugName!==b.name||expr.closureIdentity||!expr.creationSite)continue;
    const {ownerProtoId:id,pc}=expr.creationSite,p=raw.prototypes[id],n=normal.prototypes[id];
    if(!p?.lineInfo||!n)continue;
    const hints=n.instructions.find(i=>i.pc===pc);
    const index=p.instructions.findIndex(i=>i.pc===(hints?.originalPc??hints?.pc)),make=p.instructions[index];
    if(make?.opcode!==Opcode.NEWCLOSURE)continue;
    const child=raw.prototypes[p.childProtoIds[make.d]??-1];
    if(!child||child.debugName!==b.name||child.isVararg!==expr.isVararg||child.numParams!==expr.params.length||child.numUpvalues>32)continue;
    const after=p.instructions[index+child.numUpvalues+1];
    const captures=p.instructions.slice(index+1,index+child.numUpvalues+1);
    // Leave recursive REF cells and calls in their existing spelling. The
    // compiler can classify a local function declaration differently from a
    // forward-bound function when deciding whether to inline later calls.
    if(!after||captures.some(i=>i.opcode!==Opcode.CAPTURE||!i.capture||
      i.capture.type!==CaptureType.UPVAL&&i.capture.source===make.a))continue;
    const rows=p.locals.filter(l=>l.register===make.a&&l.startPc<=after.pc&&l.endPc>make.pc);
    const source=rows[0],line=lineAt(p,make.pc);
    if(rows.length!==1||!source||source.name!==b.name||source.startPc!==after.pc||source.endPc<=after.pc||
      !line||captures.some(i=>lineAt(p,i.pc)!==line)||
      p.instructions.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>=make.pc&&i.jumpTarget<after.pc))continue;
    const {kind:_,debugName:__,...detail}=expr;
    const f:Statement={...detail,kind:"function-decl",name:b.name,local:true};
    body.splice(at,2,f);
  }
  return ast;
}
