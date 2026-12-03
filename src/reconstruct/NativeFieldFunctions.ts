import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import type { Chunk, Expression } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import type { BytecodeModule } from "../decode/Prototype.js";
import { isValidIdentifier } from "./Naming.js";

/** Recover the name of an actual native field creation, not the name of a
 * scratch local introduced while splitting closure creation from its store. */
export function recoverNativeFieldFunctions(ast: Chunk, normalized: BytecodeModule, raw: BytecodeModule): Chunk {
  if (!raw.prototypes.some(p=>p.instructions.some(i=>i.opcode===Opcode.SETTABLEKS))) return ast;
  const {bindings}=analyzeBindings(ast.body);
  const owner=new Map<Expression,LexicalBinding>();
  for(const b of bindings)for(const r of b.reads)owner.set(r.node,b);
  for(const b of bindings){
    const f=b.declaration;
    if(f.kind!=="function-decl"||!f.local||!f.creationSite||f.closureIdentity||
      b.captured||b.writes.length||b.reads.length!==1||!/[0-9]$/.test(f.name))continue;
    const read=b.reads[0]!, store=read.statement;
    if(read.scope!==b.scope||store.kind!=="assign"||store.targets.length!==1||
      store.values.length!==1||store.values[0]!==read.node)continue;
    const target=store.targets[0]!;
    if(target.kind!=="property"||target.object.kind!=="identifier"||
      !isValidIdentifier(target.name)||!f.name.startsWith(target.name)||
      !/^(?:[2-9]\d*|1\d+)$/.test(f.name.slice(target.name.length)))continue;
    const receiver=owner.get(target.object);
    if(!receiver||receiver===b||receiver.captured&&receiver.writes.length)continue;
    const at=b.scope.statements.indexOf(store);
    if(at<1||b.scope.statements[at-1]!==f)continue;
    const {ownerProtoId:id,pc}=f.creationSite;
    const p=raw.prototypes[id], n=normalized.prototypes[id];
    if(!p||!n)continue;
    const normalizedClosure=n.instructions.find(i=>i.pc===pc);
    if(!normalizedClosure)continue;
    const start=p.instructions.findIndex(i=>i.pc===(normalizedClosure.originalPc??pc));
    const closure=p.instructions[start];
    if(closure?.opcode!==Opcode.NEWCLOSURE||closure.a!==normalizedClosure.a)continue;
    const child=raw.prototypes[p.childProtoIds[closure.d]??-1];
    if(!child||child.debugName!==target.name||child.numUpvalues>32)continue;
    const end=start+child.numUpvalues+1;
    const writer=p.instructions[end], field=writer&&p.constants[writer.constantIndex??-1];
    if(writer?.opcode!==Opcode.SETTABLEKS||writer.a!==closure.a||writer.b===closure.a||
      field?.kind!=="string"||field.value!==target.name||
      p.instructions.slice(start+1,end).some(i=>i.opcode!==Opcode.CAPTURE)||
      p.locals.some(l=>l.register===closure.a&&l.startPc<=writer.pc&&l.endPc>closure.pc)||
      p.instructions.some(i=>(i.pc<closure.pc||i.pc>writer.pc)&&
        i.jumpTarget!==undefined&&i.jumpTarget>closure.pc&&i.jumpTarget<=writer.pc))continue;
    b.scope.statements.splice(at-1,2,{...f,local:false,name:target.object.name+"."+target.name});
  }
  return ast;
}
