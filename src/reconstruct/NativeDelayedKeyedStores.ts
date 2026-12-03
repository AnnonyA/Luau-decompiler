import { analyzeBindings, type LexicalBinding } from "../analysis/Bindings.js";
import { ident, type Chunk, type Expression, type Statement } from "../ast/Ast.js";
import { Opcode } from "../decode/Opcode.js";
import { lineAt, type BytecodeModule } from "../decode/Prototype.js";
import { isValidIdentifier } from "./Naming.js";

/** Some empty module records are filled explicitly with dynamically read
 * enum-like keys. Their native local already exists before the first lookup.
 * Keep the allocation size and per-store order proved by those bytecodes,
 * including genuine literal fields whose key reads had drifted before it. */
export function recoverNativeDelayedKeyedStores(ast:Chunk, normalized:BytecodeModule, raw:BytecodeModule):Chunk {
  const terminal=ast.body.statements.at(-1), native=terminal?.kind==="return"&&terminal.nativeReturn;
  if(!native||native.prototypeId!==raw.mainProtoId||terminal.kind!=="return"||terminal.values.length!==1)return ast;
  const result=terminal.values[0];
  const p=raw.prototypes[native.prototypeId], n=normalized.prototypes[native.prototypeId];
  if(result?.kind!=="identifier"||!p?.lineInfo||!n||p.instructions.length>1024)return ast;
  const origin=(pc:number)=>{const i=n.instructions.find(op=>op.pc===pc);return i?.originalPc??i?.pc;};
  const startOf=(pc:number|undefined)=>p.instructions.findIndex(i=>i.pc===pc);
  const last=startOf(origin(native.pc)), exit=p.instructions[last];
  if(exit?.opcode!==Opcode.RETURN||exit.b!==2)return ast;
  const {bindings,globals}=analyzeBindings(ast.body);
  const reads=new Map<Expression,LexicalBinding | null>();
  for(const b of bindings)for(const r of b.reads){
    const seen=reads.get(r.node);
    reads.set(r.node, seen===undefined||seen===b?b:null);
  }
  const owner=reads.get(result), seed=owner?.declaration;
  if(!owner||owner.scope!==ast.body||owner.captured||owner.writes.length||owner.reads.length!==1||
    globals.has(owner.name)||seed?.kind!=="local"||seed.values.length!==1||seed.names.length!==1||
    seed.debugDeclaration||seed.types?.some(Boolean))return ast;
  const table=seed.values[0];
  const site=table?.kind==="table"&&table.nativeTableSite;
  if(table?.kind!=="table"||!site||site.ownerProtoId!==p.id||site.register!==exit.a||
    table.fields.length<2||table.fields.length>16)return ast;
  const first=startOf(origin(site.pc)), make=p.instructions[first];
  if(make?.opcode!==Opcode.NEWTABLE||make.a!==site.register||make.c!==0||make.aux!==0)return ast;
  const boundary=make.pc+make.width;
  const labels=p.locals.filter(l=>l.register===make.a&&l.startPc<=exit.pc&&l.endPc>=boundary);
  const label=labels[0];
  if(p.locals.length&&(labels.length!==1||!label||label.name!==owner.name||label.endPc<exit.pc))return ast;
  if(p.instructions.some(i=>
      i.jumpTarget!==undefined&&i.jumpTarget>make.pc&&i.jumpTarget<=exit.pc))return ast;
  // Literal generic key fields contribute to compileExprTable's hash
  // reservation. With stripped locals, the exact capacity and complete
  // closed store packet still distinguish these two forms.
  const capacity=Math.ceil(Math.log2(table.fields.length))+1;
  const delayed=make.b===0&&(!label||label.startPc===boundary);
  const literal=make.b===capacity&&(!label||label.startPc===exit.pc);
  if(!delayed&&!literal)return ast;

  const fields: typeof table.fields=[];
  const aliases=new Set<Statement>(), stores:Statement[]=[];
  const staged=ast.body.statements;
  let computed=0, cursor=first+1, line=lineAt(p,make.pc)??Infinity;
  for(const f of table.fields){
    if(f.list||f.value.kind!=="literal"||typeof f.value.value!=="string")return ast;
    let key=f.key;
    if(f.name!==undefined)key={kind:"literal",value:f.name};
    if(!key)return ast;
    if(key.kind==="identifier"){
      const b=reads.get(key), d=b?.declaration;
      if(!b||b.scope!==ast.body||b.captured||b.writes.length||b.reads.length!==1||
        d?.kind!=="local"||d.names.length!==1||d.values.length!==1||d.definition?.debugName||
        d.debugDeclaration||d.types?.some(Boolean)||d.values[0]?.kind!=="property")return ast;
      key=d.values[0];
      aliases.add(d);
    }
    const a=p.instructions[cursor], b=p.instructions[cursor+1], c=p.instructions[cursor+2];
    let consume=3, field:Expression;
    if(key.kind==="property"&&key.object.kind==="identifier"){
      const base=reads.get(key.object);
      const def=base?.declaration.kind==="local"?base.declaration.definition:undefined;
      const name=a && p.constants[a.constantIndex??-1];
      const value=b && p.constants[b.constantIndex??-1];
      if(!base||base===owner||base.writes.length||base.scope!==ast.body||
        def?.prototypeId!==p.id||def.pc>=make.pc||def.register!==a?.b||
        a?.opcode!==Opcode.GETTABLEKS||name?.kind!=="string"||name.value!==key.name||
        b?.opcode!==Opcode.LOADK||value?.kind!=="string"||value.value!==f.value.value||
        c?.opcode!==Opcode.SETTABLE||c.a!==b.a||c.b!==make.a||c.c!==a.a||
        (a.a===b.a)||a.a===make.a||b.a===make.a)return ast;
      field={kind:"index",table:ident(owner.name),key};
      computed++;
    }else if(key.kind==="literal"&&typeof key.value==="string"){
      const firstConst=a&&p.constants[a.constantIndex??-1];
      const secondConst=b&&p.constants[b.constantIndex??-1];
      if(a?.opcode!==Opcode.LOADK||a.a===make.a||firstConst?.kind!=="string")return ast;
      if(b?.opcode===Opcode.SETTABLEKS && isValidIdentifier(key.value) && firstConst.value===f.value.value &&
        secondConst?.kind==="string"&&secondConst.value===key.value&&b.a===a.a&&b.b===make.a){
        field={kind:"property",object:ident(owner.name),name:key.value};
        consume=2;
      }else{
        if(firstConst.value!==key.value||b?.opcode!==Opcode.LOADK||secondConst?.kind!=="string"||
          secondConst.value!==f.value.value||b.a===a.a||b.a===make.a||
          c?.opcode!==Opcode.SETTABLE||c.a!==b.a||c.b!==make.a||c.c!==a.a)return ast;
        field={kind:"index",table:ident(owner.name),key};
      }
    }else return ast;
    const writeLine=lineAt(p,p.instructions[cursor+consume-1]!.pc);
    if(writeLine===undefined||writeLine<=line)return ast;
    stores.push({kind:"assign",targets:[field],values:[f.value]});
    fields.push(f.name===undefined?{...f,key}:{...f});
    line=writeLine;
    cursor+=consume;
  }
  if(computed<2||cursor!==last)return ast;
  const at=staged.indexOf(seed), front=at-aliases.size;
  if(front<0||at!==staged.length-2||!staged.slice(front,at).every(s=>aliases.has(s)))return ast;
  if(literal&&!aliases.size)return ast;
  return {...ast,body:{...ast.body,statements:[...staged.slice(0,front),
    {...seed,values:[{...table,fields:delayed?[]:fields}]},...(delayed?stores:[]),terminal]}};
}
