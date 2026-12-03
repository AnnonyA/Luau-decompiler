import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** A named closure stored into an already allocated module record may be
 * printed as a declaration after that record rather than as its last literal
 * field. Require the actual native slot, setter and closed lexical scope. */
export function recoverNativeExportFieldDeclaration(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule):Chunk {
  const body=ast.body,tail=body.statements.at(-1),arg=tail?.kind==="return"&&tail.values.length===1?tail.values[0]:undefined;
  if(arg?.kind!=="identifier")return ast;
  const {bindings}=analyzeBindings(body);
  const b=bindings.find(b=>b.scope===body&&!b.writes.length&&b.reads.some(r=>r.statement===tail&&r.node===arg));
  const decl=b?.declaration;
  if(!b||decl?.kind!=="local"||decl.names.length!==1||decl.values.length!==1)return ast;
  const t=decl.values[0];
  if(t?.kind!=="table"||!t.nativeTableSite||!t.fields.length||t.fields.length>12)return ast;
  const field=t.fields.at(-1)!;
  const name=field.name,f=field.value;
  if(!name||!isValidIdentifier(name)||field.key||field.list||f.kind!=="function-expr"||f.closureIdentity||
    f.debugName!==name||!f.creationSite||!isValidIdentifier(b.name))return ast;
  // A new top-level binding in scope inside the declared field can capture
  // occurrences that were free in the initializer. Do not introduce it.
  if(f.params.includes(b.name)||analyzeBindings(f.body).globals.has(b.name))return ast;
  if(t.fields.slice(0,-1).some(x=>x.list||x.key||!x.name||x.name===name||x.value.kind!=="literal"))return ast;
  const site=t.nativeTableSite,p=raw.prototypes[site.ownerProtoId],n=normal.prototypes[site.ownerProtoId];
  if(!p?.lineInfo||!n||p.id!==raw.mainProtoId||f.creationSite.ownerProtoId!==p.id)return ast;
  const code=p.instructions,alloc=code.find(x=>x.pc===site.pc);
  if(!alloc||(alloc.opcode!==Opcode.NEWTABLE&&alloc.opcode!==Opcode.DUPTABLE)||alloc.a!==site.register)return ast;
  if(alloc.opcode===Opcode.DUPTABLE){
    const template=p.constants[alloc.d];
    const keys=template?.kind==="table"?template.keys:
      template?.kind==="tableWithConstants"?template.entries.map(e=>e.key):undefined;
    if(!keys||keys.length!==t.fields.length-1||keys.some((key,i)=>{
      const label=p.constants[key];
      return label?.kind!=="string"||label.value!==t.fields[i]?.name;
    }))return ast;
  }
  const closure=n.instructions.find(x=>x.pc===f.creationSite!.pc);
  const at=code.findIndex(x=>x.pc===(closure?.originalPc??closure?.pc)),create=code[at];
  if(create?.opcode!==Opcode.NEWCLOSURE||create.a===site.register||create.pc<=alloc.pc)return ast;
  const child=raw.prototypes[p.childProtoIds[create.d]??-1];
  if(!child||child.debugName!==name||child.numParams!==f.params.length||child.isVararg!==f.isVararg||child.numUpvalues>32)return ast;
  const index=at+1+child.numUpvalues,store=code[index];
  const setter=store&&p.constants[store.constantIndex??-1];
  if(store?.opcode!==Opcode.SETTABLEKS||store.a!==create.a||store.b!==site.register||
    setter?.kind!=="string"||setter.value!==name||lineAt(p,create.pc)!==lineAt(p,store.pc)||
    code.slice(at+1,index).some(x=>x.opcode!==Opcode.CAPTURE||x.a!==2&&x.b===site.register)||
    code.some(x=>x.pc>alloc.pc&&x.pc<store.pc&&x.defs.includes(site.register)||
      x.jumpTarget!==undefined&&x.jumpTarget>alloc.pc&&x.jumpTarget<=store.pc))return ast;
  // Confirm another native dotted declaration for the same lexical binding and
  // slot. Literal single-member objects or unrelated later stores stay intact.
  function provenFollowing(owner:LexicalBinding):boolean {
    return owner.reads.some(read=>{
      const stmt=read.statement;
      if(read.scope!==body||!read.declarationRoot||stmt.kind!=="function-decl"||stmt.local||
        stmt.creationSite?.ownerProtoId!==p!.id||stmt.name.split(".").length!==2)return false;
      const y=n!.instructions.find(x=>x.pc===stmt.creationSite!.pc);
      if(!y)return false;
      const beg=code.findIndex(x=>x.pc===(y.originalPc??y.pc)),source=code[beg];
      if(!source||source.pc<=store!.pc||source.opcode!==Opcode.NEWCLOSURE)return false;
      const proto=raw.prototypes[p!.childProtoIds[source.d]??-1];
      if(!proto||proto.numUpvalues>32)return false;
      const after=code[beg+1+proto.numUpvalues],key=after&&p!.constants[after.constantIndex??-1];
      return after?.opcode===Opcode.SETTABLEKS&&after.a===source.a&&after.b===site!.register&&
        key?.kind==="string"&&key.value!==name&&stmt.name===owner.name+"."+key.value;
    });
  }
  if(!provenFollowing(b))return ast;
  if(p.locals.some(l=>l.register===site.register&&l.startPc<=store.pc&&l.endPc>alloc.pc&&
    (l.startPc!==alloc.pc+alloc.width||l.endPc<=store.pc||l.name!==b.name)))return ast;
  const {kind:_,debugName:__,...same}=f;
  const member:Statement={...same,kind:"function-decl",local:false,name:b.name+"."+name};
  const before=body.statements.indexOf(decl);
  if(before<0)return ast;
  body.statements.splice(before,1,{...decl,values:[{...t,fields:t.fields.slice(0,-1)}]},member);
  return ast;
}
