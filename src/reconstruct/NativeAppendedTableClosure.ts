import {analyzeBindings, type LexicalBinding} from "../analysis/Bindings.js";
import {lit, type Chunk, type Expression, type FunctionExpression, type Statement, type TableExpression, type TableField} from "../ast/Ast.js";
import {CaptureType, Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

type Local=Extract<Statement,{kind:"local"}>;
type Assign=Extract<Statement,{kind:"assign"}>;
type Candidate={closure:Local; fn:FunctionExpression; record:Local; table:TableExpression; assign:Assign;
  object:Expression; source:Expression; key:string};

function fieldKey(f:TableField):string|undefined {
  return f.list?undefined:f.name??(f.key?.kind==="literal"&&typeof f.key.value==="string"?f.key.value:undefined);
}

/** A closure safely spillable before a private record changes prototype
 * registration order when earlier fields are still inline closures. Restore
 * the final field if the whole original constructor packet and sole lexical
 * use prove its original position, no aliasing and no exposed table. */
export function restoreNativeAppendedTableClosure(ast:Chunk, raw:BytecodeModule, normalized:BytecodeModule):void {
  const root=raw.prototypes[raw.mainProtoId], layout=normalized.prototypes[raw.mainProtoId];
  if (!root||!layout||raw.typesVersion<2||root.instructions.length>4096) return;
  const stmts=ast.body.statements, candidates:Candidate[]=[];
  for (let i=0;i+2<stmts.length;i++) {
    const closure=stmts[i], record=stmts[i+1], assign=stmts[i+2];
    if (closure?.kind!=="local"||closure.names.length!==1||closure.values.length!==1||closure.types?.some(Boolean)||
        closure.debugDeclaration||closure.definition?.debugName||closure.slotDefinitions||
        record?.kind!=="local"||record.names.length!==1||record.values.length!==1||
        assign?.kind!=="assign"||assign.targets.length!==1||assign.values.length!==1) continue;
    const fn=closure.values[0], table=record.values[0], target=assign.targets[0], source=assign.values[0];
    if (fn?.kind!=="function-expr"||fn.creationSite?.ownerProtoId!==root.id||fn.closureIdentity||
        table?.kind!=="table"||table.nativeTableSite?.ownerProtoId!==root.id||table.templateKeys||
        table.fields.length<1||table.fields.length>24||!table.fields.some(f=>f.value.kind==="function-expr")||
        source?.kind!=="identifier"||source.name!==closure.names[0]) continue;
    const object=target?.kind==="property"?target.object:target?.kind==="index"?target.table:undefined;
    const key=target?.kind==="property"?target.name:target?.kind==="index"&&target.key.kind==="literal"?target.key.value:undefined;
    if (object?.kind!=="identifier"||object.name!==record.names[0]||typeof key!=="string") continue;
    candidates.push({closure,fn,record,table,assign,object,source,key});
  }
  if (!candidates.length) return;
  const pcToRaw=new Map(layout.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const indexByPc=new Map(root.instructions.map((i,index)=>[i.pc,index]));
  const targets=root.instructions.flatMap(i=>i.jumpTarget===undefined?[]:[i.jumpTarget]);
  const {bindings}=analyzeBindings(ast.body);
  const resolved=new Map<object,LexicalBinding>();
  for (const b of bindings) for (const r of b.reads) resolved.set(r.node,b);
  const positions=new Map(stmts.map((s,i)=>[s,i]));
  const stringAt=(i:number|undefined)=>{
    const constant=i===undefined?undefined:root.constants[i];
    return constant?.kind==="string"?constant.value:undefined;
  };
  const removed=new Set<Statement>();
  for (const c of candidates) {
    const alias=resolved.get(c.source), record=resolved.get(c.object);
    if (alias?.declaration!==c.closure||alias.scope!==ast.body||alias.captured||alias.writes.length||alias.reads.length!==1||
        record?.declaration!==c.record||record.scope!==ast.body||record.writes.length) continue;
    const site=c.table.nativeTableSite!, options=[site.pc,pcToRaw.get(site.pc)];
    const at=options.map(pc=>pc===undefined?undefined:indexByPc.get(pc)).find(i=>{
      const op=i===undefined?undefined:root.instructions[i];
      return op?.opcode===Opcode.NEWTABLE&&op.a===site.register&&op.aux===0;
    });
    if (at===undefined) continue;
    const alloc=root.instructions[at]!, reg=alloc.a, posBefore=positions.get(c.closure)!;
    const allFields=[...c.table.fields,{key:lit(c.key),value:c.fn}], keys=new Set<string>();
    const freshRegisters=new Set([reg]);
    let cursor=at+1, eligible=true;
    for (const field of allFields) {
      const key=fieldKey(field), value=field.value;
      if (key===undefined||keys.has(key)) {eligible=false;break;}
      keys.add(key);
      let loaded:number|undefined;
      if (value.kind==="identifier") {
        // This same stable local was read before the synthetic declaration
        // was moved here. No global lookup or table access may be crossed.
        const b=resolved.get(value), position=b&&positions.get(b.declaration as Statement);
        if (!b||b.scope!==ast.body||b.writes.length||position===undefined||position>=posBefore) {eligible=false;break;}
      } else if (value.kind==="function-expr") {
        const native=value.creationSite, op=root.instructions[cursor];
        if (native?.ownerProtoId!==root.id||!op||pcToRaw.get(native.pc)!==op.pc||op.a===reg) {eligible=false;break;}
        const constant=root.constants[op.constantIndex??-1];
        const childId=op.opcode===Opcode.NEWCLOSURE?root.childProtoIds[op.d]:
          op.opcode===Opcode.DUPCLOSURE&&constant?.kind==="closure"?constant.protoId:undefined;
        const child=childId===undefined?undefined:raw.prototypes[childId];
        if (!child||(value===c.fn&&(op.opcode!==Opcode.NEWCLOSURE||!child.numUpvalues))) {eligible=false;break;}
        const packet=root.instructions.slice(cursor+1,cursor+1+child.numUpvalues);
        if (packet.length!==child.numUpvalues||packet.some(p=>p.opcode!==Opcode.CAPTURE||!p.capture||
            p.capture.type===CaptureType.UPVAL||p.capture.source===reg||p.capture.source===op.a)) {eligible=false;break;}
        loaded=op.a;
        freshRegisters.add(loaded);
        cursor+=1+child.numUpvalues;
      } else {eligible=false;break;}
      const store=root.instructions[cursor++];
      if (store?.opcode!==Opcode.SETTABLEKS||store.b!==reg||store.a===reg||
          (loaded!==undefined?store.a!==loaded:freshRegisters.has(store.a))||stringAt(store.constantIndex)!==key) {eligible=false;break;}
    }
    if (!eligible||targets.some(pc=>pc>alloc.pc&&pc<=root.instructions[cursor-1]!.pc)) continue;
    c.table.fields.push(isValidIdentifier(c.key)?{name:c.key,value:c.fn}:{key:lit(c.key),value:c.fn});
    removed.add(c.closure);
    removed.add(c.assign);
  }
  if (removed.size) ast.body.statements=stmts.filter(s=>!removed.has(s));
}
