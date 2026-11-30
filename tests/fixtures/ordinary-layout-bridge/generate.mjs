import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode,encodeE} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const packet=[a("GETGLOBAL",3),0,j("LOADK",4,1),a("MOVE",5,2),a("CALL",3,3,1)];
function root(explicit){
  const code=[j("LOADN",0,3),j("LOADN",1,1),j("LOADN",2,1),0,...packet,0];
  const repeated=code.length;
  code.push(...packet);
  if(explicit)code.push(encodeE(Opcode.JUMPX,0));
  const step=code.length;
  code.push(j("FORNLOOP",0,repeated-code.length-1));
  code[3]=j("FORNPREP",0,code.length-4);
  code[9]=j("JUMP",0,step-10);
  code.push(a("GETGLOBAL",0),0,j("LOADK",1,2),a("LOADNIL",2),a("CALL",0,3,1),a("RETURN",0,1));
  return {maxStackSize:6,numParams:0,numUpvalues:0,constants:["print","i","done"].map(value=>({kind:"string",value})),instructions:code};
}
for(const [name,explicit] of [["ordinary-layout-bridge",false],["genuine-interrupt-bridge",true]]){
  writeFileSync(new URL(name+".luauc",import.meta.url),writeBytecode(root(explicit),{version:6,typesVersion:1}));
}
