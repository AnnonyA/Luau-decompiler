import {analyzeBindings} from '../analysis/Bindings.js';
import {ident,type Chunk,type TableField} from '../ast/Ast.js';
import {Opcode} from '../decode/Opcode.js';
import type {BytecodeModule} from '../decode/Prototype.js';

/** Keep an anonymous returned export record inline when its fields are
 * already-materialized lexical closures. Preserve named records, recursive
 * helpers, extra consumers and all closure creation/capture sites. */
export function recoverDirectModuleReturn(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const list=ast.body.statements;
  const returned=list.at(-1), possibleExport=list.at(-2);
  const member=possibleExport?.kind==='function-decl'&&!possibleExport.local?possibleExport:undefined;
  const record=list.at(member?-3:-2);
  if(record?.kind!=='local'||record.names.length!==1||record.values.length!==1||
    record.debugDeclaration||record.definition?.debugName||
    returned?.kind!=='return'||returned.values.length!==1||
    returned.values[0]?.kind!=='identifier'||returned.values[0].name!==record.names[0])return ast;
  const table=record.values[0];
  if(table?.kind!=='table'||table.fields.length<2||table.fields.length>16||
    table.fields.some(f=>f.list||f.value.kind!=='identifier'||
      f.value.name!==(f.name??(f.key?.kind==='literal'&&typeof f.key.value==='string'?f.key.value:undefined))))return ast;
  // The returned native register is the materialized table itself. A real
  // debug local there belongs to the source and should not be eliminated.
  const site=returned.nativeReturn;
  if(!site||site.prototypeId!==module.mainProtoId)return ast;
  const proto=raw.prototypes[site.prototypeId], normalized=module.prototypes[site.prototypeId];
  const at=normalized?.instructions.find(i=>i.pc===site.pc);
  const exit=at&&proto?.instructions.find(i=>i.pc===(at.originalPc??at.pc));
  if(!exit||exit.opcode!==Opcode.RETURN||exit.b!==2||!proto?.lineInfo||
    proto.locals.some(l=>l.register===exit.a&&l.startPc<=exit.pc&&l.endPc>exit.pc))return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const owner=bindings.find(b=>b.declaration===record);
  if(!owner||owner.captured||owner.writes.length||owner.reads.length!==(member?2:1)||
    !owner.reads.some(r=>r.node===returned.values[0]) ||
    member&&!owner.reads.some(r=>r.statement===member&&r.declarationRoot))return ast;
  for(const field of table.fields){
    const fn=bindings.find(b=>b.reads.some(r=>r.node===field.value));
    if(!fn||fn.captured||fn.writes.length||fn.declaration.kind!=='function-decl'||!fn.declaration.local||
      fn.scope!==ast.body||fn.scope===fn.declaration.body||!fn.declaration.creationSite)return ast;
  }
  if(!member)return {...ast,body:{...ast.body,statements:[...list.slice(0,-2),{...returned,values:[table]}]}};

  const opening=member.creationSite;
  const key=member.name.slice(record.names[0]!.length+1);
  if(member.name!==record.names[0]+'.'+key||!key||!/^[A-Za-z_]\w*$/.test(key)||
    globals.has(key)||bindings.some(b=>b.name===key)||!opening||opening.ownerProtoId!==proto.id||
    table.fields.some(f=>f.name===key||f.key?.kind==='literal'&&f.key.value===key))return ast;
  const now=normalized?.instructions.find(i=>i.pc===opening.pc);
  const create=now&&proto.instructions.find(i=>i.pc===(now.originalPc??now.pc));
  const constant=create?.opcode===Opcode.DUPCLOSURE?proto.constants[create.d]:undefined;
  const child=constant?.kind==='closure'?raw.prototypes[constant.protoId]:undefined;
  if(!create||child?.debugName!==key||child.numUpvalues||
    proto.instructions.filter(i=>i.opcode===Opcode.DUPCLOSURE&&i.d===create.d).length!==1||
    !proto.locals.some(l=>l.name===key&&l.register===create.a&&l.startPc===create.pc+create.width&&l.endPc>exit.pc))return ast;
  const prefix=proto.instructions.filter(i=>i.pc>create.pc&&i.pc<exit.pc);
  const tableWrite=prefix.find(i=>i.opcode===Opcode.DUPTABLE&&i.a===exit.a);
  const publish=prefix.find(i=>i.opcode===Opcode.SETTABLEKS&&i.a===create.a&&i.b===exit.a);
  const field=publish?.constantIndex!==undefined?proto.constants[publish.constantIndex]:undefined;
  if(!tableWrite||!publish||publish.pc<tableWrite.pc||field?.kind!=='string'||field.value!==key||
    prefix[0]!==tableWrite||prefix.at(-1)!==publish||
    prefix.slice(1).some(i=>i.opcode!==Opcode.SETTABLEKS||i.b!==exit.a))return ast;
  const extra:TableField={name:key,value:ident(key)};
  // The raw closure was created before allocating the returned table.
  // Preserve that order and keep the same native closure identity metadata.
  return {...ast,body:{...ast.body,statements:[...list.slice(0,-3),
    {...member,local:true,name:key,line:child.lineDefined||undefined},
    {...returned,values:[{...table,fields:[...table.fields,extra]}]}]}};
}
