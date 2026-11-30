import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const strs=(...values)=>values.map(value=>({kind:"string",value}));
const worker=open=>({numParams:2,numUpvalues:0,maxStackSize:15,constants:strs("print","left","right","after"),instructions:[
  j("LOADN",2,2),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,6),
  j("LOADN",14,77),a("GETGLOBAL",5),0,a("MOVE",6,4),a("CALL",5,2,1),j("FORNLOOP",2,-5),
  a("GETGLOBAL",5),0,j("JUMPIFNOT",0,4),
  a("MOVE",6,1),j("LOADK",7,1),a("CALL",6,2,0),j("JUMP",0,3),
  a("MOVE",6,1),j("LOADK",7,2),a("CALL",6,2,0),
  a("CALL",5,open?0:2,1),a("GETGLOBAL",5),0,j("LOADK",6,3),a("CALL",5,2,1),a("RETURN",0,1),
]});
const maker={numParams:1,numUpvalues:0,maxStackSize:4,constants:strs("tail"),instructions:[
  a("LOADNIL",1),j("LOADK",2,0),a("LOADNIL",3),a("RETURN",0,5),
]};
const root=open=>({numParams:0,numUpvalues:0,maxStackSize:5,children:[worker(open),maker],instructions:[
  j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),
  ...[1,0].flatMap(flag=>[a("MOVE",2,0),a("LOADB",3,flag),a("MOVE",4,1),a("CALL",2,3,1)]),
  a("RETURN",0,1),
]});
writeFileSync(new URL("shared-open-continuation.luauc",import.meta.url),writeBytecode(root(true),{version:6,typesVersion:1}));
writeFileSync(new URL("shared-fixed-continuation.luauc",import.meta.url),writeBytecode(root(false),{version:6,typesVersion:1}));
