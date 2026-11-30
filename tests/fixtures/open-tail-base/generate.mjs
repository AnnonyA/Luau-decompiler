import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const strs=(...values)=>values.map(value=>({kind:"string",value}));
const worker={numParams:2,numUpvalues:0,maxStackSize:15,constants:strs("print","left","right"),instructions:[
  j("LOADN",2,2),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,6),
  j("LOADN",14,77),a("GETGLOBAL",5),0,a("MOVE",6,4),a("CALL",5,2,1),j("FORNLOOP",2,-5),
  a("NOP",0),a("NOP",0),j("JUMPIFNOT",0,4),
  a("MOVE",6,1),j("LOADK",7,1),a("CALL",6,2,0),j("JUMP",0,3),
  a("MOVE",6,1),j("LOADK",7,2),a("CALL",6,2,0),
  a("RETURN",6,0),
]};
const maker={numParams:1,numUpvalues:0,maxStackSize:4,constants:strs("tail"),instructions:[
  a("LOADNIL",1),j("LOADK",2,0),a("LOADNIL",3),a("RETURN",0,5),
]};
const root={numParams:0,numUpvalues:0,maxStackSize:6,children:[worker,maker],constants:strs("print"),instructions:[
  j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),
  ...[1,0].flatMap(flag=>[a("GETGLOBAL",2),0,a("MOVE",3,0),a("LOADB",4,flag),a("MOVE",5,1),a("CALL",3,3,0),a("CALL",2,0,1)]),
  a("RETURN",0,1),
]};
writeFileSync(new URL("open-tail-base.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
