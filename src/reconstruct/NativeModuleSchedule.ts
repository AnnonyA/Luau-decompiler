import {analyzeBindings} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {Opcode} from "../decode/Opcode.js";
import type {BytecodeModule} from "../decode/Prototype.js";
import type {DecodedInstruction} from "../decode/DecodedInstruction.js";

interface Event {
  stmt:Statement;
  first:number;
  last:number;
  declared?:string;
  scopeNames?:ReadonlySet<string>;
}

/** Commit a straight-line module's independent initialization at the original
 * native allocation sites, rather than at its first reconstructed use. */
export function recoverNativeModuleSchedule(ast:Chunk,normal:BytecodeModule,raw:BytecodeModule,protectedInitializers?:Set<Statement>):Chunk {
  const body=ast.body,tail=body.statements.at(-1);
  if(tail?.kind!=="return"||tail.values.length!==1||tail.values[0]?.kind!=="identifier")return ast;
  const p=raw.prototypes[raw.mainProtoId],np=normal.prototypes[raw.mainProtoId];
  if(!p?.lineInfo||!np||p.instructions.length>2048)return ast;
  const {bindings,globals}=analyzeBindings(body),root=bindings.filter(b=>b.scope===body);
  if(globals.has("getfenv")||globals.has("setfenv"))return ast;
  const owner=root.find(b=>!b.writes.length&&b.reads.some(r=>r.node===tail.values[0]));
  if(!owner||owner.declaration.kind!=="local"||owner.declaration.values[0]?.kind!=="table")return ast;
  const methods=new Set(owner.reads.filter(r=>r.scope===body&&r.declarationRoot).map(r=>r.statement));
  if(methods.size<2)return ast;
  const names=new Map<string,number>();
  for(const b of root)names.set(b.name,(names.get(b.name)??0)+1);
  const code=p.instructions,byPc=new Map(code.map((i,k)=>[i.pc,k]));
  const nPc=new Map(np.instructions.map(i=>[i.pc,i.originalPc??i.pc]));
  const immediate=(i:DecodedInstruction|undefined,e:Expression|undefined):boolean=>{
    if(!i||e?.kind!=="literal")return false;
    if(i.opcode===Opcode.LOADNIL)return e.value===null;
    if(i.opcode===Opcode.LOADN)return Object.is(e.value,i.d);
    if(i.opcode===Opcode.LOADB)return i.c===0&&e.value===Boolean(i.b);
    const k=p.constants[i.constantIndex??-1];
    return (i.opcode===Opcode.LOADK||i.opcode===Opcode.LOADKX)&&!!k&&
      ("value" in k&&Object.is(e.value,k.value)||k.kind==="nil"&&e.value===null);
  };
  function event(stmt:Statement):Event|undefined {
    if(stmt.kind==="local"&&stmt.names.length===1&&stmt.values.length===1&&!stmt.syntheticValueSnapshot&&!stmt.slotDefinitions){
      const declared=stmt.names[0]!,v=stmt.values[0];
      if(names.get(declared)!==1||globals.has(declared)||stmt.types?.some(t=>t!==undefined&&!["number","boolean","string","nil","number?","boolean?","string?"].includes(t)))return;
      if(v?.kind==="literal"&&stmt.definition?.prototypeId===p!.id){
        const at=byPc.get(stmt.definition.pc);
        if(at!==undefined&&code[at]?.a===stmt.definition.register&&immediate(code[at],v))
          return {stmt,first:at,last:at,declared};
      }else if(v?.kind==="table"&&v.nativeTableSite?.ownerProtoId===p!.id&&v.fields.length<=8){
        const {pc,register}=v.nativeTableSite,at=byPc.get(pc),alloc=at===undefined?undefined:code[at];
        if(at===undefined||!alloc||alloc.a!==register||v.fields.some(f=>f.key||f.list||!f.name||f.value.kind!=="literal"))return;
        let last=at;
        if(alloc.opcode===Opcode.NEWTABLE){
          if(alloc.aux!==0)return;
          for(const f of v.fields){
            const load=code[last+1],store=code[last+2],key=p!.constants[store?.constantIndex??-1];
            if(!load||!store||!immediate(load,f.value)||load.a===register||store.opcode!==Opcode.SETTABLEKS||
              store.a!==load.a||store.b!==register||key?.kind!=="string"||key.value!==f.name)return;
            last+=2;
          }
        }else if(alloc.opcode===Opcode.DUPTABLE){
          const template=p!.constants[alloc.d];
          if(template?.kind!=="tableWithConstants"||template.entries.length!==v.fields.length||
            template.entries.some((entry,k)=>{
              const key=p!.constants[entry.key],value=p!.constants[entry.value],f=v.fields[k]!;
              return key?.kind!=="string"||key.value!==f.name||f.value.kind!=="literal"||!value||
                !("value" in value)||!Object.is(f.value.value,value.value);
            }))return;
        }else return;
        const boundary=code[last]!.pc+code[last]!.width;
        const lanes=p!.locals.filter(l=>l.register===register&&l.startPc<=boundary&&l.endPc>alloc.pc);
        if(lanes.some(l=>l.name!==declared||l.startPc!==alloc.pc+alloc.width||l.endPc<boundary))return;
        return {stmt,first:at,last,declared};
      }
    }
    if(stmt.kind!=="function-decl"||stmt.local||!methods.has(stmt)||stmt.creationSite?.ownerProtoId!==p!.id)return;
    const at=byPc.get(nPc.get(stmt.creationSite.pc)??-1),create=at===undefined?undefined:code[at];
    if(at===undefined||!create)return;
    const constant=create.opcode===Opcode.DUPCLOSURE?p!.constants[create.d]:undefined;
    const child=create.opcode===Opcode.NEWCLOSURE?p!.childProtoIds[create.d]:constant?.kind==="closure"?constant.protoId:undefined;
    const count=raw.prototypes[child??-1]?.numUpvalues;
    if(count===undefined||count>32)return;
    const last=at+1+count,store=code[last],key=p!.constants[store?.constantIndex??-1];
    const table=owner!.declaration.kind==="local"?owner!.declaration.values[0]:undefined;
    if(store?.opcode!==Opcode.SETTABLEKS||store.a!==create.a||table?.kind!=="table"||
      table.nativeTableSite?.register!==store.b||key?.kind!=="string"||stmt.name!==owner!.name+"."+key.value||
      code.slice(at+1,last).some(i=>i.opcode!==Opcode.CAPTURE))return;
    return {stmt,first:at,last,scopeNames:analyzeBindings(stmt.body).globals};
  }
  const events=body.statements.map(event);
  for(let i=0;i<events.length;){
    if(!events[i]){i++;continue;}
    let j=i+1;while(events[j])j++;
    const span=events.slice(i,j) as Event[],ordered=span.slice().sort((a,b)=>a.first-b.first);
    const methodsBefore=span.filter(e=>!e.declared),methodsAfter=ordered.filter(e=>!e.declared);
    const safe=span.length>1&&methodsBefore.length>0&&methodsBefore.every((x,k)=>x===methodsAfter[k])&&
      ordered.some((e,k)=>span[k]!==e)&&ordered.every((v,k)=>k===0||ordered[k-1]!.last+1===v.first)&&
      !code.some(x=>x.jumpTarget!==undefined&&x.jumpTarget>=code[ordered[0]!.first]!.pc&&
        x.jumpTarget<=code[ordered.at(-1)!.last]!.pc);
    if(safe&&span.every(v=>!v.declared||methodsBefore.every(m=>{
      if(!m.scopeNames?.has(v.declared!))return true;
      return (span.indexOf(v)<span.indexOf(m))===(ordered.indexOf(v)<ordered.indexOf(m));
    })&&(!methodsBefore.length||v.stmt!==owner.declaration||methodsBefore.every(m=>ordered.indexOf(v)<ordered.indexOf(m))))){
      if(span.some(e=>e.stmt===owner.declaration))protectedInitializers?.add(owner.declaration);
      body.statements.splice(i,span.length,...ordered.map(e=>e.stmt));
    }
    i=j;
  }
  return ast;
}
