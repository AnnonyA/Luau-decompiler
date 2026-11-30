import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const worker={maxStackSize:5,numParams:1,numUpvalues:0,instructions:[
  a("MOVE",1,0),j("LOADN",2,1),j("LOADN",3,1),j("FORNPREP",1,1),a("CLOSEUPVALS",4),
  j("LOADN",1,42),a("LOADNIL",2),j("LOADN",3,0),a("RETURN",1,4),
]};
const root={maxStackSize:5,numParams:0,numUpvalues:0,isVararg:true,children:[worker],
 constants:["print","pcall","not numeric"].map(value=>({kind:"string",value})),instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),
  ...[2,0].flatMap(limit=>[a("MOVE",2,0),j("LOADN",3,limit),a("CALL",2,2,4),a("GETGLOBAL",1),0,a("CALL",1,4,1)]),
  a("GETGLOBAL",1),1,a("MOVE",2,0),j("LOADK",3,2),a("CALL",1,3,2),
  a("GETGLOBAL",0),0,a("CALL",0,2,1),a("RETURN",0,1),
]};
writeFileSync(new URL("close-only-prep.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
