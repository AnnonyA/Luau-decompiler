import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const n=(reg,value)=>j("LOADN",reg,value);
function program(terminal) {
  const worker={
    maxStackSize:7,numParams:0,numUpvalues:0,constants:[{kind:"number",value:1}],
    instructions:[
      n(4,0), n(1,2), n(2,1), n(3,1), j("FORNPREP",1,2),
      a("ADDK",4,4,0), j("FORNLOOP",1,-2),
      n(1,2), n(2,1), n(3,1), j("FORNPREP",1,3),
      ...(terminal ? [a("MOVE",5,4),a("LOADNIL",6),a("RETURN",5,3)]
                   : [a("ADDK",4,4,0),j("FORNLOOP",1,-2),a("NOP",0)]),
      (terminal?n(5,99):a("MOVE",5,4)),a("LOADNIL",6),a("RETURN",5,3)
    ]
  };
  return {maxStackSize:4,numParams:0,numUpvalues:0,children:[worker],
    constants:[{kind:"string",value:"print"}],instructions:[
      a("GETGLOBAL",0),0,j("NEWCLOSURE",1,0),a("CALL",1,1,0),a("CALL",0,0,1),a("RETURN",0,1)
    ]};
}
for(const [id,terminal] of [["reused-terminal-prep",true],["reused-live-step-control",false]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(program(terminal),{version:6,typesVersion:1}));
}
