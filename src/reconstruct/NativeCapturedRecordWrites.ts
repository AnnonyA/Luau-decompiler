import {analyzeBindings} from "../analysis/Bindings.js";
import {ident, lit, type Chunk, type Statement} from "../ast/Ast.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {BytecodeModule, Prototype} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

/** A record constructor can make named fields compiler-foldable, dropping
 * an original upvalue read. Keep proved scalar writes separate when the
 * actual artifact instead allocates an empty record and then captures it. */
export function restoreNativeCapturedRecordWrites(ast:Chunk, raw:BytecodeModule, normal:BytecodeModule): void {
  const root=raw.prototypes[raw.mainProtoId], layout=normal.prototypes[raw.mainProtoId];
  if (!root || !layout || raw.typesVersion<2 || root.instructions.length>4096 ||
      !root.childProtoIds.some(id=>{const child=raw.prototypes[id]; return !!child && nativeUpvalueTypes(child,raw.typesVersion)?.includes(15);})) return;
  const ops=root.instructions;
  const nativeIndex=new Map(ops.map((op,index)=>[op.pc,index]));
  const normalizedPC=new Map(layout.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const targets=ops.flatMap(op=>op.jumpTarget===undefined?[]:[op.jumpTarget]);
  const insert=new Map<Statement,Statement[]>();
  const {bindings}=analyzeBindings(ast.body);
  const stringAt=(index:number|undefined)=>{
    const k=index===undefined?undefined:root.constants[index];
    return k?.kind==="string"?k.value:undefined;
  };
  for (const binding of bindings) {
    const decl=binding.declaration;
    if (!binding.captured || binding.scope!==ast.body || binding.writes.length ||
        decl.kind!=="local" || decl.types?.[0]!==undefined || decl.names.length!==1 || decl.values.length!==1) continue;
    const value=decl.values[0];
    if (value?.kind!=="table" || value.fields.length<2 || value.fields.length>8 || value.templateKeys ||
        value.nativeTableSite?.ownerProtoId!==root.id) continue;
    const site=value.nativeTableSite;
    const at=nativeIndex.get(normalizedPC.get(site.pc)??site.pc);
    const alloc=at===undefined?undefined:ops[at];
    if (at===undefined || alloc?.opcode!==Opcode.NEWTABLE || alloc.a!==site.register || alloc.aux!==0) continue;
    const keys=new Set<string>(), writes:Statement[]=[];
    let pos=at+1;
    for (const field of value.fields) {
      const key=field.name??(field.key?.kind==="literal" && typeof field.key.value==="string"?field.key.value:undefined);
      const load=ops[pos], store=ops[pos+1];
      if (!key || keys.has(key) || field.value.kind!=="literal" || typeof field.value.value!=="string" ||
          (load?.opcode!==Opcode.LOADK && load?.opcode!==Opcode.LOADKX) || load.a===alloc.a ||
          store?.opcode!==Opcode.SETTABLEKS || store.a!==load.a || store.b!==alloc.a ||
          stringAt(load.constantIndex)!==field.value.value || stringAt(store.constantIndex)!==key) break;
      keys.add(key);
      const object=ident(binding.name);
      writes.push({kind:"assign",targets:[isValidIdentifier(key)?{kind:"property",object,name:key}:
        {kind:"index",table:object,key:lit(key)}],values:[field.value]});
      pos+=2;
    }
    const create=ops[pos];
    if (writes.length!==value.fields.length || !create) continue;
    const constant=create.opcode===Opcode.DUPCLOSURE?root.constants[create.d]:undefined;
    const childId:number|undefined=constant?.kind==="closure"?constant.protoId:
      create.opcode===Opcode.NEWCLOSURE?root.childProtoIds[create.d]:undefined;
    const child:Prototype|undefined=childId===undefined?undefined:raw.prototypes[childId];
    if (!child?.numUpvalues || create.a===alloc.a) continue;
    const packet=ops.slice(pos+1,pos+1+child.numUpvalues);
    if (packet.length!==child.numUpvalues || packet.some(op=>op.opcode!==Opcode.CAPTURE) ||
        targets.some(pc=>pc>alloc.pc && pc<=packet.at(-1)!.pc)) continue;
    const slot=packet.findIndex(op=>op.capture?.type===CaptureType.VAL && op.capture.source===alloc.a);
    if (slot<0 || nativeUpvalueTypes(child,raw.typesVersion)?.[slot]!==15 ||
        !child.instructions.some((op,index)=>{
          const next=child.instructions[index+1];
          const key=next?.constantIndex===undefined?undefined:child.constants[next.constantIndex];
          return op.opcode===Opcode.GETUPVAL && op.b===slot && next?.opcode===Opcode.GETTABLEKS &&
            next.b===op.a && key?.kind==="string" && keys.has(key.value);
        })) continue;
    value.fields=[];
    insert.set(decl,writes);
  }
  if (insert.size) ast.body.statements=ast.body.statements.flatMap(statement=>[statement,...(insert.get(statement)??[])]);
}
