import type {DecodedInstruction} from "../decode/DecodedInstruction.js";
import {CaptureType,Opcode} from "../decode/Opcode.js";
import type {BytecodeModule,Prototype} from "../decode/Prototype.js";
import type {BasicBlock} from "../cfg/ControlFlowGraph.js";
import {isValidIdentifier} from "./Naming.js";

export type RecordPacket={writes:ReadonlyMap<number,string>;end:number;keys:readonly string[];callOwned?:true};

function loadValue(proto:Prototype,op:DecodedInstruction):string|boolean|number|null|undefined{
  if(op.opcode===Opcode.LOADB&&op.c===0)return op.b!==0;
  if(op.opcode===Opcode.LOADN)return op.d;
  if(op.opcode===Opcode.LOADNIL)return null;
  if(op.opcode===Opcode.LOADK||op.opcode===Opcode.LOADKX){
    const x=proto.constants[op.constantIndex??-1];
    if(x?.kind==="nil")return null;
    if(x?.kind==="string"||x?.kind==="boolean"||x?.kind==="number")return x.value;
  }
}

/** An ordered native DUPTABLE initially owns its exact slots. Recover
 * field names only when the complete initializer consists of successive
 * private one-use stores and any closure captures only stable outer cells. */
export function recordConstructorPacket(
  mod:BytecodeModule,proto:Prototype,block:BasicBlock,alloc:DecodedInstruction,
  eligible:(op:DecodedInstruction)=>boolean, useCount:(op:DecodedInstruction)=>number,
  safeOuterCapture:(r:number)=>boolean,
):RecordPacket|undefined{
  if(alloc.opcode!==Opcode.DUPTABLE)return;
  const template=proto.constants[alloc.d];
  if(template?.kind!=="table"&&template?.kind!=="tableWithConstants")return;
  const entries=template.kind==="table"?template.keys.map(key=>({key,value:-1})):template.entries;
  if(entries.length<2||entries.length>32)return;
  const keys:string[]=[],declared=new Set<string>(),dynamic:string[]=[];
  for(const entry of entries){
    const k=proto.constants[entry.key],value=proto.constants[entry.value];
    if(k?.kind!=="string"||!isValidIdentifier(k.value)||declared.has(k.value))return;
    declared.add(k.value);keys.push(k.value);
    if(entry.value<0)dynamic.push(k.value);
    else if(value?.kind!=="nil"&&value?.kind!=="string"&&value?.kind!=="boolean"&&value?.kind!=="number")return;
  }
  if(!dynamic.length)return;
  const ops=block.instructions,at=ops.indexOf(alloc);
  if(at<0)return;
  let i=at+1;
  const writes=new Map<number,string>();
  const take=():DecodedInstruction|undefined=>{
    const op=ops[i++];
    return op&&op.jumpTarget===undefined&&eligible(op)?op:undefined;
  };
  for(const key of dynamic){
    let producer=take();
    if(!producer||producer.a<=alloc.a)return;
    let keyRegister:number|undefined;
    if(template.kind==="table"){
      if(loadValue(proto,producer)!==key||useCount(producer)!==1)return;
      keyRegister=producer.a;
      producer=take();
      if(!producer||producer.a<=alloc.a||producer.a===keyRegister)return;
    }
    const transient=new Set<number>();
    if(template.kind==="tableWithConstants"&&proto.id===mod.mainProtoId){
      // The native inliner can materialize a proven literal capture into a
      // fresh slot immediately before creating the field closure.
      while(loadValue(proto,producer)!==undefined&&i<ops.length&&transient.size<4){
        const next=ops[i]!;
        if(next.opcode!==Opcode.NEWCLOSURE&&loadValue(proto,next)===undefined)break;
        if(producer.a<=alloc.a||useCount(producer)!==1||transient.has(producer.a))return;
        transient.add(producer.a);
        const input=take();if(!input)return;producer=input;
      }
      if(transient.size&&producer.opcode!==Opcode.NEWCLOSURE)return;
    }
    if(producer.opcode===Opcode.NEWCLOSURE||producer.opcode===Opcode.DUPCLOSURE){
      const target=proto.constants[producer.d],id=producer.opcode===Opcode.NEWCLOSURE?
        proto.childProtoIds[producer.d]:target?.kind==="closure"?target.protoId:undefined;
      const child=id===undefined?undefined:mod.prototypes[id];
      if(!child||child.debugName!==key||child.numUpvalues>4||
         producer.opcode===Opcode.DUPCLOSURE&&child.numUpvalues)return;
      for(let n=0;n<child.numUpvalues;n++){
        const cap=take();
        if(cap?.capture?.type!==CaptureType.VAL)return;
        const source=cap.capture.source;
        if(!transient.delete(source)&&(source>=alloc.a||!safeOuterCapture(source)))return;
      }
      if(transient.size)return;
    }else if(loadValue(proto,producer)===undefined)return;
    if(useCount(producer)!==1)return;
    const store=take();
    if(!store||store.a!==producer.a||store.b!==alloc.a)return;
    if(keyRegister!==undefined){
      if(store.opcode!==Opcode.SETTABLE||store.c!==keyRegister)return;
    }else{
      const k=proto.constants[store.constantIndex??-1];
      if(store.opcode!==Opcode.SETTABLEKS||k?.kind!=="string"||k.value!==key)return;
    }
    writes.set(store.pc,key);
  }
  const end=ops[i-1]!.pc;
  return {writes,end,keys};
}
