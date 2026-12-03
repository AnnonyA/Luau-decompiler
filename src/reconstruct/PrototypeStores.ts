import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import {ident,type Chunk,type Expression,type Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import {lineAt,type BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

/** Preserve the delayed writes on a native local prototype rather than
 * pretending that source declared an already constructed record. Require
 * a complete native string-key store packet and prove every field value. */
export function recoverPrototypeStores(ast:Chunk,normalized:BytecodeModule,raw:BytecodeModule):Chunk {
  const proto=raw.prototypes[raw.mainProtoId];
  if(!proto?.lineInfo)return ast;
  const {bindings}=analyzeBindings(ast.body);
  const options=bindings.filter(b=>b.scope===ast.body&&b.declaration.kind==="local"&&b.declaration.names.length===1&&
    b.declaration.values.length===1&&b.declaration.values[0]?.kind==="table"&&!b.writes.length&&
    b.reads.some(r=>r.declarationRoot&&r.statement.kind==="function-decl"&&r.statement.name.startsWith(b.name+":")));
  if(!options.length)return ast;
  const owners=new Map<object,LexicalBinding|null>();
  for(const b of bindings)for(const r of [...b.reads,...b.writes]){
    const old=owners.get(r.node);
    owners.set(r.node,old===undefined||old===b?b:null);
  }
  const indices=new Map(proto.instructions.map((ins,i)=>[ins.pc,i]));
  const rawPcBySite=new Map(normalized.prototypes[proto.id]?.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const replacements=new Map<object,Statement[]>();
  const unparen=(expr:Expression):Expression=>{while(expr.kind==="paren")expr=expr.expression;return expr;};
  for(const b of options){
    const d=b.declaration;
    if(d.kind!=="local"||d.debugDeclaration||d.types?.some(Boolean))continue;
    const table=d.values[0];
    if(table?.kind!=="table"||table.fields.length<2||table.fields.length>32)continue;
    const site=table.nativeTableSite;
    if(!site||site.ownerProtoId!==proto.id)continue;
    const from=indices.get(site.pc),allocation=from===undefined?undefined:proto.instructions[from];
    if(from===undefined||allocation?.opcode!==Opcode.NEWTABLE||allocation.a!==site.register||allocation.aux!==0)continue;
    const first=allocation.pc+allocation.width;
    // At O0 an explicitly named record initializer uses literal LOADK keys
    // and SETTABLE, not this empty allocation followed by SETTABLEKS.
    // At higher levels require the authentic local interval to open before
    // the first store, unlike a declaration with an initializer.
    const range=proto.locals.filter(l=>l.register===site.register&&l.startPc===first&&l.name===b.name);
    if(allocation.b!==0&&range.length!==1)continue;
    let lastLine=lineAt(proto,allocation.pc)??Infinity, cursor=from+1;
    const seen=new Set<string>(), statements:Statement[]=[];
    let effect:Extract<Statement,{kind:"local"}>|undefined;
    for(const f of table.fields){
      const key=f.name??(f.key?.kind==="literal"?f.key.value:undefined),value=f.value;
      let emitted:Expression=value;
      if(f.list||typeof key!=="string"||!isValidIdentifier(key)||seen.has(key)||
        (value.kind!=="literal"&&value.kind!=="identifier")||value.kind==="identifier"&&value.name===b.name)break;
      let stop=cursor,store:typeof proto.instructions[number]|undefined;
      for(;stop<cursor+16;stop++){
        const ins=proto.instructions[stop];
        if(!ins)break;
        if(ins.opcode===Opcode.SETTABLEKS&&ins.b===site.register){store=ins;break;}
        if(ins.defs.includes(site.register)||ins.uses.includes(site.register)||
          ins.jumpTarget!==undefined||ins.capture||ins.opcode===Opcode.RETURN)break;
      }
      const constant=store?.constantIndex===undefined?undefined:proto.constants[store.constantIndex];
      const line=store===undefined?undefined:lineAt(proto,store.pc);
      if(!store||constant?.kind!=="string"||constant.value!==key||line===undefined||line<=lastLine)break;
      const packet=proto.instructions.slice(cursor,stop);
      const writers=packet.filter(ins=>ins.defs.includes(store.a));
      if(value.kind==="literal"){
        const writer=writers[0];
        if(writers.length!==1||packet.length!==1||!writer||
          !(writer.opcode===Opcode.LOADN&&Object.is(value.value,writer.d)||
            writer.opcode===Opcode.LOADNIL&&value.value===null||
            writer.opcode===Opcode.LOADB&&writer.c===0&&value.value===(writer.b!==0)||
            writer.opcode===Opcode.LOADK&&writer.constantIndex!==undefined&&
              literalEqual(value,proto.constants[writer.constantIndex])))break;
      }else{
        const owner=owners.get(value),ownDecl=owner?.declaration;
        if(!owner||owner===b||owner.captured||owner.writes.length||ownDecl?.kind!=="local")break;
        if(ownDecl.definition?.prototypeId===proto.id&&ownDecl.definition.register===store.a){
          const definition=indices.get(ownDecl.definition.pc);
          if(definition===undefined||definition>=stop||!proto.instructions[definition]?.defs.includes(store.a)||
            proto.instructions.slice(definition+1,stop).some(ins=>ins.defs.includes(store.a)))break;
        }else{
          // A synthetic opaque call may have been materialized before the
          // class declaration. Recover the native store evaluation only
          // when it is this exact fixed-result producer and its sole use.
          if(effect||ownDecl.definition||ownDecl.debugDeclaration||ownDecl.types?.some(Boolean)||
            ownDecl.values.length!==1||ownDecl.names.length!==1||owner.scope!==ast.body||
            owner.reads.length!==1||owner.reads[0]!.node!==value||b.name==="table")break;
          const source=ownDecl.values[0]!,call=unparen(source),writer=packet.at(-1);
          if(call.kind!=="call"||call.open||call.args.length!==1||
            call.callee.kind!=="property"||call.callee.object.kind!=="identifier"||
            call.callee.object.name!=="table"||call.callee.name!=="freeze"||owners.has(call.callee.object)||
            call.args[0]?.kind!=="table"||call.args[0].fields.length||
            call.evaluation?.ownerProtoId!==proto.id||writer?.opcode!==Opcode.CALL||
            writer.a!==store.a||writer.b!==2||writer.c!==2||rawPcBySite.get(call.evaluation.pc)!==writer.pc)break;
          effect=ownDecl;emitted=source;
        }
      }
      seen.add(key);lastLine=line;cursor=stop+1;
      statements.push({kind:"assign",targets:[{kind:"property",object:ident(b.name),name:key}],values:[emitted]});
    }
    if(statements.length!==table.fields.length||
      (range.length&&range[0]!.endPc<proto.instructions[cursor-1]!.pc)||
      proto.instructions.some(ins=>ins.jumpTarget!==undefined&&ins.jumpTarget>allocation.pc&&ins.jumpTarget<=proto.instructions[cursor-1]!.pc))continue;
    const restored:Statement[]=[{...d,values:[{...table,fields:[]}]},...statements];
    if(effect){
      const before=ast.body.statements.indexOf(effect),after=ast.body.statements.indexOf(d);
      const stopPc=proto.instructions[cursor-1]!.pc;
      if(before<0||after<=before||after-before>3||
        ast.body.statements.slice(before+1,after).some(s=>{
          const v=s.kind==="local"&&s.names.length===1&&s.values.length===1?s.values[0]:undefined;
          return s.kind!=="local"||s.definition?.prototypeId!==proto.id||s.definition.pc<=stopPc||
            s.names.includes(b.name)||s.debugDeclaration||s.definition.debugName||v?.kind!=="property"||
            v.object.kind!=="identifier"||v.object.name===b.name;
        })||replacements.has(effect))continue;
      replacements.set(effect,restored);replacements.set(d,[]);
    }else replacements.set(d,restored);
  }
  return replacements.size?{...ast,body:{...ast.body,statements:ast.body.statements.flatMap(s=>replacements.get(s)??[s])}}:ast;
}

function literalEqual(ast:Extract<Expression,{kind:"literal"}>,constant:BytecodeModule["prototypes"][number]["constants"][number]|undefined):boolean {
  return !!constant&&(constant.kind==="nil"?ast.value===null:
    (constant.kind==="string"||constant.kind==="number"||constant.kind==="boolean")&&Object.is(ast.value,constant.value));
}
