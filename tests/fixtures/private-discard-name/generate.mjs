import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(value)=>({kind:"string",value});
function make(protectedName){
  const callable={maxStackSize:1,numParams:0,numUpvalues:0,debugName:protectedName?"_":"keep",instructions:[
    j("LOADN",0,3),a("RETURN",0,2),
  ]};
  const effect={maxStackSize:2,numParams:0,numUpvalues:0,constants:[s("print"),s("effect")],instructions:[
    a("GETGLOBAL",0),0,j("LOADK",1,1),a("CALL",0,2,1),a("RETURN",0,1),
  ]};
  return {maxStackSize:4,numParams:0,numUpvalues:0,children:[callable,effect],constants:[s("print")],instructions:[
    j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),a("CALL",1,1,2),
    a("GETGLOBAL",1),0,a("MOVE",2,0),a("CALL",2,1,2),a("LOADNIL",3),a("CALL",1,3,1),a("RETURN",0,1),
  ]};
}
for(const [id,protectedName] of [["private-discard-name",true],["ordinary-discard-name",false]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(make(protectedName),{version:6,typesVersion:1}));
}
