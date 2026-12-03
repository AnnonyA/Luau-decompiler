import {analyzeBindings} from '../analysis/Bindings.js';
import {ident,type Chunk,type Statement,type TableField} from '../ast/Ast.js';
import {CaptureType,isFastCall,Opcode} from '../decode/Opcode.js';
import {lineAt,type BytecodeModule} from '../decode/Prototype.js';

/** Return an adjacent anonymous table expression in place. Only the
 * separate preallocated-closure rewrite moves a declaration across it. */
export function recoverDirectModuleReturn(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const late = recoverEarlyNativeExport(ast,module,raw);
  if(late!==ast)return late;
  const list=ast.body.statements;
  const returned=list.at(-1), possibleExport=list.at(-2);
  const member=possibleExport?.kind==='function-decl'&&!possibleExport.local?possibleExport:undefined;
  const record=list.at(member?-3:-2);
  if(record?.kind!=='local'||record.names.length!==1||record.values.length!==1||
    record.debugDeclaration||record.definition?.debugName||
    returned?.kind!=='return'||returned.values.length!==1||
    returned.values[0]?.kind!=='identifier'||returned.values[0].name!==record.names[0])return ast;
  const table=record.values[0];
  if(table?.kind!=='table'||table.fields.length<1||table.fields.length>16)return ast;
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
  const lexicalClosures=table.fields.every(f=>{
    if(f.list||f.value.kind!=='identifier'||
       f.value.name!==(f.name??(f.key?.kind==='literal'&&typeof f.key.value==='string'?f.key.value:undefined)))return false;
    const fn=bindings.find(b=>b.reads.some(r=>r.node===f.value));
    return !!fn&&!fn.captured&&!fn.writes.length&&fn.declaration.kind==='function-decl'&&fn.declaration.local&&
      fn.scope===ast.body&&fn.scope!==fn.declaration.body&&!!fn.declaration.creationSite;
  });
  // Moving the whole expression, not its fields, keeps key/value order,
  // field arity, closure allocation and errors at the same evaluation point.
  if(!member){
    const direct=()=>({...ast,body:{...ast.body,statements:[...list.slice(0,-2),{...returned,values:[table]}]}});
    if(lexicalClosures&&table.fields.length>1)return direct();
    const exitIndex=proto.instructions.indexOf(exit);
    const finish=proto.instructions[exitIndex-1];
    // A stripped named table also has no local debug record. A distinct
    // RETURN source line still proves there is a separate statement.
    if(!finish||lineAt(proto,finish.pc)!==lineAt(proto,exit.pc))return ast;
    const ownsFinalStore=finish.opcode===Opcode.SETLIST?finish.a===exit.a:
      [Opcode.SETTABLE,Opcode.SETTABLEKS,Opcode.SETTABLEN].includes(finish.opcode)&&finish.b===exit.a;
    if(!ownsFinalStore)return ast;
    let writer=exitIndex-1;
    while(writer>=0&&!proto.instructions[writer]!.defs.includes(exit.a))writer--;
    const allocate=proto.instructions[writer];
    if(!allocate||![Opcode.DUPTABLE,Opcode.NEWTABLE].includes(allocate.opcode)||
       proto.instructions.slice(writer+1,exitIndex).some(i=>i.jumpTarget!==undefined||i.opcode===Opcode.RETURN))return ast;
    return direct();
  }
  if(!lexicalClosures)return ast;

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
    proto.instructions.filter(i=>i.opcode===Opcode.DUPCLOSURE&&i.d===create.d).length!==1)return ast;
  const creationLine=lineAt(proto,create.pc);
  const liveNames=proto.locals.filter(l=>l.register===create.a&&l.startPc<=exit.pc&&l.endPc>create.pc);
  const linked=liveNames.length===1&&liveNames[0]!.name===key&&liveNames[0]!.startPc===create.pc+create.width&&
    liveNames[0]!.endPc>exit.pc;
  if(liveNames.length&&!linked)return ast;
  const prefix=proto.instructions.filter(i=>i.pc>create.pc&&i.pc<exit.pc);
  const tableWrite=prefix.find(i=>i.opcode===Opcode.DUPTABLE&&i.a===exit.a);
  const publish=prefix.find(i=>i.opcode===Opcode.SETTABLEKS&&i.a===create.a&&i.b===exit.a);
  const field=publish?.constantIndex!==undefined?proto.constants[publish.constantIndex]:undefined;
  const tableLine=tableWrite&&lineAt(proto,tableWrite.pc);
  if(!linked&&(creationLine===undefined||tableLine===undefined||creationLine>=tableLine))return ast;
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

/** Restore a native allocation at chunk entry and its later, named writes.
 * The object is not read, aliased, captured or made observable in between. */
function recoverEarlyNativeExport(ast:Chunk,module:BytecodeModule,raw:BytecodeModule):Chunk {
  const list=ast.body.statements, returned=list.at(-1), last=list.at(-2);
  const member=last?.kind==='function-decl'&&!last.local?last:undefined;
  const record=list.at(member?-3:-2);
  if(record?.kind!=='local'||record.names.length!==1||record.values.length!==1||
    returned?.kind!=='return'||returned.values.length!==1||returned.values[0]?.kind!=='identifier'||
    returned.values[0].name!==record.names[0])return ast;
  const table=record.values[0], site=returned.nativeReturn;
  if(table?.kind!=='table'||table.fields.length<2||table.fields.length>64||!site||site.prototypeId!==raw.mainProtoId)return ast;
  const prototype=raw.prototypes[site.prototypeId]!, normalized=module.prototypes[site.prototypeId]!;
  const byPc=new Map(prototype.instructions.map(i=>[i.pc,i]));
  const normalizedPc=new Map(normalized.instructions.map(i=>[i.pc,i]));
  const map=(pc:number)=>{
    const i=normalizedPc.get(pc);
    return i&&byPc.get(i.originalPc??i.pc);
  };
  const exit=map(site.pc), entry=prototype.instructions.find(i=>i.opcode!==Opcode.PREPVARARGS);
  if(!prototype.lineInfo||exit?.opcode!==Opcode.RETURN||exit.b!==2||entry?.opcode!==Opcode.NEWTABLE||
    entry.a!==exit.a||entry.c!==0||prototype.instructions.at(-1)!==exit)return ast;
  const exportName=record.names[0]!;
  const ranges=prototype.locals.filter(l=>l.register===entry.a&&l.startPc===entry.pc+entry.width&&l.endPc===exit.pc+exit.width);
  if(ranges.length!==1||ranges[0]!.name!==exportName)return ast;
  const keys=table.fields.map(f=>!f.list&&f.value.kind==='identifier'&&f.value.name===f.name?f.name:undefined);
  if(keys.some(k=>k===undefined))return ast;
  const newName=member?.name.slice(exportName.length+1);
  if(member&&(member.name!==exportName+'.'+newName||!newName||!/^[A-Za-z_]\w*$/.test(newName)))return ast;
  if(newName)keys.push(newName);
  if(new Set(keys).size!==keys.length)return ast;

  const beforeExit=prototype.instructions.at(-2);
  // Closing later captures after publication does not close the export slot.
  const close=beforeExit?.opcode===Opcode.CLOSEUPVALS&&beforeExit.a>entry.a;
  const code=prototype.instructions.slice(prototype.instructions.indexOf(entry)+1,close?-2:-1);
  const stores=code.slice(-keys.length), preStores=code.slice(0,-keys.length);
  if(stores.length!==keys.length||!preStores.length||stores.some((i,n)=>{
    const k=i.constantIndex===undefined?undefined:prototype.constants[i.constantIndex];
    return i.opcode!==Opcode.SETTABLEKS||i.b!==entry.a||i.a===entry.a||k?.kind!=='string'||k.value!==keys[n]||
      (n>0&&((lineAt(prototype,i.pc)??0)<=(lineAt(prototype,stores[n-1]!.pc)??0)));
  })||lineAt(prototype,exit.pc)===(lineAt(prototype,stores.at(-1)!.pc))||
    preStores.some(i=>i.defs.includes(entry.a)||i.uses.includes(entry.a)||
      i.capture?.type!==CaptureType.UPVAL&&i.capture?.source===entry.a||
      (i.jumpTarget!==undefined&&!isFastCall(i.opcode))||
      i.opcode===Opcode.RETURN))return ast;

  const {bindings,globals}=analyzeBindings(ast.body);
  const owner=bindings.find(b=>b.declaration===record);
  if(!owner||owner.captured||owner.writes.length||owner.reads.length!==(member?2:1)||globals.has(exportName)||
    bindings.some(b=>b!==owner&&b.name===exportName)||!owner.reads.some(r=>r.node===returned.values[0]))return ast;
  if(member&&(!newName||globals.has(newName)||bindings.some(b=>b.name===newName)||
    !owner.reads.some(r=>r.statement===member&&r.declarationRoot)))return ast;
  let moved:Statement|undefined;
  for(const [n,key] of keys.entries()){
    const store=stores[n]!, field=table.fields[n];
    const owner=field?bindings.find(b=>b.reads.some(r=>r.node===field.value)):undefined;
    const fn=field?owner?.declaration:member;
    if(fn?.kind!=='function-decl'||field&&(!fn.local||owner?.scope!==ast.body||owner?.writes.length)||
      !fn.creationSite||fn.creationSite.ownerProtoId!==prototype.id)return ast;
    const rawSite=map(fn.creationSite.pc);
    if(!rawSite||!preStores.includes(rawSite)||rawSite.a!==store.a||
      ![Opcode.NEWCLOSURE,Opcode.DUPCLOSURE].includes(rawSite.opcode))return ast;
    const closure=rawSite.opcode===Opcode.DUPCLOSURE?prototype.constants[rawSite.d]:undefined;
    const childId=closure?.kind==='closure'?closure.protoId:prototype.childProtoIds[rawSite.d];
    const child=childId===undefined?undefined:raw.prototypes[childId];
    if(!child||child.debugName!==key)return ast;
    const begin=preStores.indexOf(rawSite)+1;
    const captures=preStores.slice(begin,begin+child.numUpvalues);
    if(captures.length!==child.numUpvalues||captures.some(i=>i.opcode!==Opcode.CAPTURE))return ast;
    const end=captures.at(-1)??rawSite;
    if(!prototype.locals.some(l=>l.name===key&&l.register===rawSite.a&&
      l.startPc===end.pc+end.width&&l.endPc>store.pc)||
      preStores.slice(begin+captures.length).some(i=>i.defs.includes(rawSite.a)))return ast;
    if(!field){
      if(begin+captures.length!==preStores.length)return ast;
      moved={...fn,local:true,name:key!,line:child.lineDefined||undefined};
    }
  }
  const assignments=keys.map((key):Statement=>({kind:'assign',
    targets:[{kind:'property',object:ident(exportName),name:key!}],values:[ident(key!)]}));
  return {...ast,body:{...ast.body,statements:[
    {...record,values:[{kind:'table',fields:[]}]},...list.slice(0,member?-3:-2),
    ...(moved?[moved]:[]),...assignments,returned,
  ]}};
}
