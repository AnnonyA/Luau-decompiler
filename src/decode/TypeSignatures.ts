import type {Prototype} from "./Prototype.js";

// Luau Common/include/Luau/Bytecode.h, LBC_TYPE_* (type encodings 1–3).
// Type aliases and table structure are not present in a wire signature.
const tags=new Map<number,string>([
  [0,"nil"],[1,"boolean"],[2,"number"],[3,"string"],[4,"{ [any]: any }"],
  [5,"(...any) -> ...any"],[6,"thread"],[7,"userdata"],[8,"vector"],[9,"buffer"],
]);
function spelling(byte:number):string|undefined{
  const tag=byte&127,name=tags.get(tag);
  if(!name)return undefined;
  if(!(byte&128))return name;
  if(tag===0)return "nil";
  return tag===5?`(${name})?`:`${name}?`;
}
export interface NativeLocalType {register:number;startPc:number;endPc:number;type:string}
export interface WireTypes {
  parameters?:Array<string|undefined>;
  locals:NativeLocalType[];
  /** Count before unsupported type tags are filtered. */
  localRecordCount:number;
}

/** Extract only actual fixed parameter/typed local evidence. v2/v3 carry
 * three u32 headers and independent upvalue/local sections. Invalid
 * or truncated records never add a guessed type. */
export function nativeTypes(proto:Prototype,version:number):WireTypes|undefined{
  const data=proto.typeInfo;
  if(!data?.length||version<1||version>3)return;
  let at=0,size=data.length,locals=0,upvalues=0;
  const u32=()=>{
    let value=0;
    for(let i=0;i<5;i++){
      const byte=data[at++];if(byte===undefined||i===4&&byte>15)return;
      value+=(byte&127)*2**(i*7);
      if(!(byte&128))return value;
    }
  };
  if(version>=2){
    const fs=u32(),us=u32(),ls=u32();
    if(fs===undefined||us===undefined||ls===undefined||us>proto.numUpvalues||
       fs+us+at>data.length||ls>Math.floor((data.length-fs-us-at)/4))return;
    size=fs;upvalues=us;locals=ls;
  }
  const end=at+size;
  let parameters:Array<string|undefined>|undefined;
  if(size){
    if(size!==proto.numParams+2||data[at++]!==5||data[at++]!==proto.numParams||end>data.length)return;
    const types=Array.from(data.subarray(at,end),spelling);
    if(types.some(Boolean))parameters=types;
  }
  at=end+upvalues;
  const typed:NativeLocalType[]=[];
  for(let j=0;j<locals;j++){
    const tag=data[at++],reg=data[at++],start=u32(),duration=u32();
    if(tag===undefined||reg===undefined||reg>=proto.maxStackSize||start===undefined||duration===undefined||
       start>proto.code.length||duration>proto.code.length-start)return;
    const type=spelling(tag);
    if(type&&duration>0)typed.push({register:reg,startPc:start,endPc:start+duration,type});
  }
  if(at!==data.length)return;
  return {parameters,locals:typed,localRecordCount:locals};
}
export function nativeParameterTypes(proto:Prototype,version:number):Array<string|undefined>|undefined{
  return nativeTypes(proto,version)?.parameters;
}
