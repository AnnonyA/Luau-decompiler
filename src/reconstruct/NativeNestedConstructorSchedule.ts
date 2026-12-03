import {analyzeBindings,type LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement,TableExpression,TableField} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import {isValidIdentifier} from "./Naming.js";

const load=(op:Opcode)=>op===Opcode.LOADK||op===Opcode.LOADKX;
const allocation=(op:Opcode)=>op===Opcode.NEWTABLE||op===Opcode.DUPTABLE;
const bareLocal=(s:Statement|Expression):s is Extract<Statement,{kind:"local"}>=>
  s.kind==="local"&&s.names.length===1&&s.values.length===1&&!s.definition?.debugName&&
  !s.debugDeclaration&&!s.slotDefinitions&&!s.types?.some(Boolean);
const staticTable=(t:TableExpression,depth=0):boolean=>depth<48&&t.fields.every(f=>
  (!f.key||f.key.kind==="literal")&&(f.value.kind==="literal"||
    f.value.kind==="table"&&staticTable(f.value,depth+1)));

/** A native module return can initialize a private record one nested table
 * at a time. Rejoin spilled child declarations only when the original
 * allocation/store schedule and the retained lexical bindings both agree. */
export function recoverNativeNestedConstructorSchedule(ast:Chunk,raw:BytecodeModule):Chunk {
  const body=ast.body,stmts=body.statements,tail=stmts.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1)return ast;
  const {bindings}=analyzeBindings(body);
  const uses=new Map<Expression,LexicalBinding|null>();
  for(const b of bindings)for(const r of b.reads){
    const prev=uses.get(r.node);uses.set(r.node,prev===undefined||prev===b?b:null);
  }
  const origin=tail.values[0];
  let decl:Extract<Statement,{kind:"local"}>|undefined;
  if(origin?.kind==="identifier"){
    const owner=uses.get(origin);
    const d=owner?.declaration;
    if(!owner||owner.scope!==body||owner.captured||owner.writes.length||owner.reads.length!==1||
      !d||!bareLocal(d)||stmts.at(-2)!==d)return ast;
    decl=d;
  }
  const consumer=decl??tail,t=decl?.values[0]??origin,site=t?.kind==="table"?t.nativeTableSite:undefined;
  if(t?.kind!=="table"||!site||site.ownerProtoId!==raw.mainProtoId||t.fields.length<2||t.fields.length>64)return ast;
  const p=raw.prototypes[site.ownerProtoId];
  if(!p)return ast;
  const code=p.instructions,start=code.findIndex(x=>x.pc===site.pc),outer=code[start];
  if(outer?.opcode!==Opcode.DUPTABLE||outer.a!==site.register)return ast;
  const template=p.constants[outer.d];
  const keys=template?.kind==="table"?template.keys:
    template?.kind==="tableWithConstants"&&template.entries.every(e=>e.value===-1)?template.entries.map(e=>e.key):undefined;
  if(!keys||keys.length!==t.fields.length||new Set(keys).size!==keys.length)return ast;
  const moved:Statement[]=[],fields:TableField[]=[];
  let cursor=start+1,sawInlineEffect=false;
  for(const [i,field] of t.fields.entries()){
    const label=p.constants[keys[i]!],name=field.name??(field.key?.kind==="literal"?field.key.value:undefined);
    if(!label||label.kind!=="string"||name!==label.value||!isValidIdentifier(label.value)||field.list)return ast;
    let child:Expression|undefined=field.value;
    if(child.kind==="identifier"){
      const b=uses.get(child),s=b?.declaration;
      if(!b||b.scope!==body||b.writes.length||b.captured||b.reads.length!==1||
        b.reads[0]?.statement!==consumer||!s||!bareLocal(s)||sawInlineEffect)return ast;
      child=s.values[0];moved.push(s);
    }else{
      if(child.kind!=="table")return ast;
      if(!staticTable(child))sawInlineEffect=true;
    }
    if(child?.kind!=="table"||child.nativeTableSite?.ownerProtoId!==p.id)return ast;
    const childSite=child.nativeTableSite;
    const first=code[cursor],keyed=!!first&&load(first.opcode);
    if(keyed&&(first!.a!==outer.a+1||first!.constantIndex!==keys[i]))return ast;
    const creation=code[cursor+Number(keyed)];
    if(!creation||!allocation(creation.opcode)||creation.pc!==childSite.pc||
      creation.a!==childSite.register||creation.a!==outer.a+1+Number(keyed))return ast;
    let j=cursor+Number(keyed)+1;
    for(;j<code.length&&j-cursor<192;j++){
      const op=code[j]!;
      if(op.b===outer.a&&(op.opcode===Opcode.SETTABLE||op.opcode===Opcode.SETTABLEKS))break;
      if(op.jumpTarget!==undefined||op.opcode===Opcode.RETURN||op.opcode===Opcode.NEWCLOSURE||
        op.opcode===Opcode.DUPCLOSURE||op.opcode===Opcode.CAPTURE||
        op.uses.includes(outer.a)||op.defs.includes(outer.a)||op.defs.includes(creation.a)||
        keyed&&op.defs.includes(first!.a))return ast;
    }
    const write=code[j];
    if(!write||write.a!==creation.a||write.b!==outer.a||
      (keyed?(write.opcode!==Opcode.SETTABLE||write.c!==first!.a):
        (write.opcode!==Opcode.SETTABLEKS||write.constantIndex!==keys[i])))return ast;
    if(p.locals.some(l=>l.startPc<=write.pc&&l.endPc>creation.pc&&l.register===creation.a))return ast;
    fields.push({name:label.value,value:child});
    cursor=j+1;
  }
  const terminal=code[cursor],from=stmts.length-(decl?2:1)-moved.length;
  if(moved.length<2||from<0||moved.some((s,k)=>stmts[from+k]!==s)||terminal?.opcode!==Opcode.RETURN||
    terminal.b!==2||terminal.a!==outer.a||terminal!==code.at(-1)||
    p.locals.some(l=>l.startPc<=terminal.pc&&l.endPc>outer.pc&&l.register===outer.a)||
    code.some(i=>i.jumpTarget!==undefined&&i.jumpTarget>outer.pc&&i.jumpTarget<=terminal.pc))return ast;
  const returned={...tail,values:[{...t,fields}]};
  return {...ast,body:{...body,statements:[...stmts.slice(0,from),returned]}};
}
