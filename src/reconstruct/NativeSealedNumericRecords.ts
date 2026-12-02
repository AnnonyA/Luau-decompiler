import type {LexicalBinding} from "../analysis/Bindings.js";
import type {Chunk,Expression,Statement} from "../ast/Ast.js";
import {normalizationSource} from "../decode/NormalizeControlFlow.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";

type RecordSeal={fields:ReadonlyMap<string,number>;register:number;pc:number};

/** Witness a primitive read from an original, unescaped numeric table.
 * A captured record belongs to the exact native root register and all
 * creations of this descendant capture it by value. */
export function sealedNativeNumericRecords(ast:Chunk,module:BytecodeModule,bindings:readonly LexicalBinding[]){
  const main=module.prototypes[module.mainProtoId],raw=main&&normalizationSource(main);
  const none=(_e:Expression,_p:Prototype,_pc:number,_capture:number|undefined,_reg:number,_w:number)=>false;
  if(!main||!raw?.lineInfo||raw.instructions.length>20000)return none;
  const mapped=new Map(main.instructions.map(o=>[o.pc,o.originalPc??o.pc])),sites=new Map(raw.instructions.map(o=>[o.pc,o]));
  const offers=new Map<Expression,RecordSeal|null>();
  let any=false;
  for(const b of bindings){
    const decl=b.declaration;
    if(b.scope!==ast.body||decl.kind!=="local"||decl.names.length!==1||decl.values.length!==1||b.writes.length||!b.reads.length)continue;
    const v=decl.values[0];
    if(v?.kind!=="table"||v.allocationSite?.ownerProtoId!==main.id||!v.fields.length||v.fields.length>18)continue;
    const pc=mapped.get(v.allocationSite.pc),dup=pc===undefined?undefined:sites.get(pc);
    const k=dup&&raw.constants[dup.d];
    if(pc===undefined||dup?.opcode!==Opcode.DUPTABLE||dup.a!==v.allocationSite.register||k?.kind!=="tableWithConstants")continue;
    const values=new Map<string,number>();
    for(const item of k.entries){
      const key=raw.constants[item.key],value=raw.constants[item.value];
      if(key?.kind!=="string"||value?.kind!=="number"||!Number.isFinite(value.value))break;
      values.set(key.value,value.value);
    }
    if(values.size!==v.fields.length||k.entries.length!==values.size||!v.fields.every(f=>
      !f.key&&!f.list&&f.name!==undefined&&f.value.kind==="literal"&&Object.is(f.value.value,values.get(f.name))))continue;
    const seal={fields:values,register:dup.a,pc};
    for(const read of b.reads)offers.set(read.node,offers.has(read.node)&&offers.get(read.node)!==seal?null:seal);
    any=true;
  }
  if(!any)return none;
  const invalid=new Set<RecordSeal>(),observed=new Set<Expression>(),pending:Array<[unknown,object|null,boolean]>=[[ast.body,null,false]];
  let budget=95000;
  while(pending.length){
    const [node,parent,target]=pending.pop()!;
    if(!node||typeof node!=="object")continue;
    if(--budget<0)return none;
    const expression=node as Expression,row=node as Statement;
    if(expression.kind==="identifier"&&offers.has(expression)){
      const seal=offers.get(expression),prop=parent as Expression|null;
      if(seal){
        if(target||prop?.kind!=="property"||prop.object!==expression||!seal.fields.has(prop.name))invalid.add(seal);
        else observed.add(expression);
      }
    }
    if(row.kind==="assign"){
      pending.push([row.targets,row,true],[row.values,row,false]);continue;
    }
    if(row.kind==="compound-assign"){
      pending.push([row.target,row,true],[row.value,row,false]);continue;
    }
    for(const item of Object.values(node))pending.push([item,node,target]);
  }
  const captureChecks=new Map<string,boolean>();
  function registerSurvives(seal:RecordSeal,until:number):boolean{
    return until>seal.pc&&!raw!.instructions.some(q=>q.pc>seal.pc&&q.pc<until&&
      (q.defs.includes(seal.register)||q.opcode===Opcode.CALL&&q.c===0&&q.a<=seal.register)||
      q.pc<seal.pc&&q.jumpTarget!==undefined&&q.jumpTarget>seal.pc&&q.jumpTarget<=until);
  }
  function captureAt(id:number,register:number,seal:RecordSeal):boolean{
    const key=[id,register,seal.pc].join(":");
    if(captureChecks.has(key))return captureChecks.get(key)!;
    let count=0,valid=true;
    for(const [i,op] of raw!.instructions.entries()){
      const k=raw!.constants[op.d],child=op.opcode===Opcode.DUPCLOSURE&&k?.kind==="closure"?k.protoId:
        op.opcode===Opcode.NEWCLOSURE?raw!.childProtoIds[op.d]:undefined;
      if(child!==id)continue;
      const cap=raw!.instructions[i+1+register];
      if(cap?.opcode!==Opcode.CAPTURE||cap.capture?.type!==CaptureType.VAL||
         cap.capture.source!==seal.register||!registerSurvives(seal,op.pc)){valid=false;break;}
      count++;
    }
    const result=valid&&count>0;
    captureChecks.set(key,result);return result;
  }
  return (e:Expression,p:Prototype,lookupPc:number,capture:number|undefined,register:number,want:number):boolean=>{
    if(e.kind!=="property"||!observed.has(e.object))return false;
    const seal=offers.get(e.object);
    if(!seal||invalid.has(seal)||!Object.is(seal.fields.get(e.name),want))return false;
    return p.id===raw.id?capture===undefined&&register===seal.register&&registerSurvives(seal,lookupPc):
      capture!==undefined&&captureAt(p.id,capture,seal);
  };
}
