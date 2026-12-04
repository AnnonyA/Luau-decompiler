import {analyzeBindings,replaceReferences,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type FunctionDeclaration,type Statement} from "../ast/Ast.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {nativeUpvalueTypes} from "./NativeFormalTypes.js";

type TableInfo={binding:LexicalBinding; fields:Set<string>; pc:number; position:number};

/** A constructor template may be compile-time scalar-foldable in source,
 * yet an original optimized child reads its fields through actual captured
 * tables (for example after compiler inlining). Give those exact immutable
 * slots ordinary lexical aliases. The table, identity, lookup, and field
 * evaluation order stay unchanged; no writes to the constructor are added. */
export function restoreNativeCapturedTemplateReads(ast:Chunk,raw:BytecodeModule,normal:BytecodeModule):void {
  const parent=raw.prototypes[raw.mainProtoId], layout=normal.prototypes[raw.mainProtoId];
  if(raw.typesVersion<2||!parent||!layout||parent.instructions.length>4096||
      !parent.constants.some(c=>c.kind==="tableWithConstants"&&c.entries.length>0&&c.entries.every(e=>e.value>=0)))return;
  const stmts=ast.body.statements;
  const positions=new Map(stmts.map((s,i)=>[s,i]));
  const original=new Map(parent.instructions.map((op,i)=>[op.pc,i]));
  const normalized=new Map(layout.instructions.map(op=>[op.pc,op.originalPc??op.pc]));
  const {bindings,globals}=analyzeBindings(ast.body);
  if(["debug","getfenv","setfenv"].some(x=>globals.has(x)))return;
  const used=new Set([...globals,...bindings.map(b=>b.name)]), tables=new Map<number,TableInfo[]>();
  for(const b of bindings){
    const decl=b.declaration;
    if(b.scope!==ast.body||!b.captured||b.writes.length||decl.kind!=="local"||
        decl.values.length!==1||decl.names.length!==1)continue;
    const t=decl.values[0], position=positions.get(decl);
    if(position===undefined||t?.kind!=="table"||t.nativeTableSite?.ownerProtoId!==parent.id)continue;
    const info=t.nativeTableSite;
    const at=original.get(info.pc)??original.get(normalized.get(info.pc)??-1);
    const alloc=at===undefined?undefined:parent.instructions[at];
    const template=parent.constants[alloc?.constantIndex??-1];
    if(alloc?.opcode!==Opcode.DUPTABLE||alloc.a!==info.register||template?.kind!=="tableWithConstants"||
        template.entries.length!==t.fields.length||t.fields.length<1||t.fields.length>16)continue;
    const fields=new Set<string>();
    for(const [i,slot] of template.entries.entries()){
      const f=t.fields[i], k=parent.constants[slot.key], v=parent.constants[slot.value];
      const name=f?.name??(f?.key?.kind==="literal"?f.key.value:undefined);
      if(!f||f.list||f.value.kind!=="literal"||k?.kind!=="string"||name!==k.value||
          fields.has(k.value)||(v?.kind!=="number"&&v?.kind!=="string"&&v?.kind!=="boolean")||
          !Object.is(v.value,f.value.value))break;
      fields.add(k.value);
    }
    if(fields.size!==t.fields.length)continue;
    const info2={binding:b,fields,pc:alloc.pc,position};
    const bucket=tables.get(alloc.a);
    if(bucket)bucket.push(info2);else tables.set(alloc.a,[info2]);
  }
  if(!tables.size)return;
  for(const [position,node] of stmts.entries()){
    if(node.kind!=="function-decl"||!node.local||node.creationSite?.ownerProtoId!==parent.id)continue;
    const fn:FunctionDeclaration=node;
    const pc=normalized.get(node.creationSite.pc), at=pc===undefined?undefined:original.get(pc);
    const op=at===undefined?undefined:parent.instructions[at];
    const template=parent.constants[op?.constantIndex??-1];
    const id=op?.opcode===Opcode.NEWCLOSURE?parent.childProtoIds[op.d]:
      op?.opcode===Opcode.DUPCLOSURE&&template?.kind==="closure"?template.protoId:undefined;
    const child=id===undefined?undefined:raw.prototypes[id];
    if(!op||at===undefined||!child||child.numUpvalues<1||child.numUpvalues>4||child.maxStackSize>120)continue;
    const tags=nativeUpvalueTypes(child,raw.typesVersion);
    if(!tags||tags.length!==child.numUpvalues||tags.some(x=>x!==15))continue;
    const nativeFields=new Map<number,Set<string>>();
    let valid=true;
    for(const [i,insn] of child.instructions.entries()){
      if(insn.opcode===Opcode.SETUPVAL||insn.capture?.type===CaptureType.UPVAL){valid=false;break;}
      if(insn.opcode!==Opcode.GETUPVAL)continue;
      const next=child.instructions[i+1], key=child.constants[next?.constantIndex??-1];
      if(next?.opcode!==Opcode.GETTABLEKS||next.b!==insn.a||next.a!==insn.a||key?.kind!=="string"){valid=false;break;}
      const fields=nativeFields.get(insn.b);
      if(fields)fields.add(key.value);else nativeFields.set(insn.b,new Set([key.value]));
    }
    if(!valid||nativeFields.size!==child.numUpvalues)continue;
    const slotBindings:TableInfo[]=[];
    for(let slot=0;slot<child.numUpvalues;slot++){
      const capture=parent.instructions[at+1+slot]?.capture, read=nativeFields.get(slot);
      const possible=capture?.type===CaptureType.VAL?tables.get(capture.source)?.filter(t=>t.pc<op.pc&&t.position<position):undefined;
      const table=possible?.length===1?possible[0]:undefined;
      if(!table||!read||[...read].some(key=>!table.fields.has(key))||slotBindings.includes(table)||
          parent.instructions.some(i=>i.pc>table.pc&&i.pc<=op.pc&&
            (i.defs.includes(capture!.source)||i.capture?.type===CaptureType.REF&&i.capture.source===capture!.source)))break;
      slotBindings.push(table);
    }
    if(slotBindings.length!==child.numUpvalues)continue;
    const uses=new Map<object,string>(), inside=new Set<object>();
    const pending:unknown[]=[fn.body];
    while(pending.length&&inside.size<16000){
      const item=pending.pop();
      if(!item||typeof item!=="object"||inside.has(item))continue;
      const n=item as Expression|Statement;
      if(n.kind==="function-expr"||n.kind==="function-decl")continue;
      inside.add(item);
      if(n.kind==="property"&&n.object.kind==="identifier")uses.set(n.object,n.name);
      if(n.kind==="index"&&n.table.kind==="identifier"&&n.key.kind==="literal"&&typeof n.key.value==="string")
        uses.set(n.table,n.key.value);
      for(const v of Object.values(item))pending.push(v);
    }
    if(pending.length)continue;
    const refs=slotBindings.map(t=>t.binding.reads.filter(r=>r.scope===fn.body||inside.has(r.node)));
    if(refs.some((list,slot)=>!list.length||list.some(r=>!inside.has(r.node)||
        !uses.has(r.node)||!nativeFields.get(slot)!.has(uses.get(r.node)!))))continue;
    const names:string[]=[], replacements=new Map<object,object>();
    for(const [slot,list] of refs.entries()){
      let name="record", i=1;
      while(used.has(name))name="record"+(++i);
      used.add(name);
      names.push(name);
      for(const r of list)replacements.set(r.node,ident(name));
    }
    fn.body=replaceReferences(fn.body,replacements);
    fn.body.statements.unshift({kind:"local",names,values:slotBindings.map(t=>ident(t.binding.name))});
  }
}
