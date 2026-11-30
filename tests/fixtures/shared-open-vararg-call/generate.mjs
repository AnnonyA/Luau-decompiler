import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
const packet=[a("GETGLOBAL",2),0,j("LOADK",3,1),a("GETVARARGS",4,0)];
const worker={maxStackSize:10,numParams:1,numUpvalues:0,isVararg:true,constants:s("print", "args"),instructions:[
  a("PREPVARARGS",1),j("JUMPIFNOT",0,6),j("LOADN",1,17),...packet,j("JUMP",0,5),
  j("LOADN",1,23),...packet,a("CALL",2,0,1),a("LOADNIL",2),a("RETURN",1,3),
]};
const root={maxStackSize:10,numParams:0,numUpvalues:0,isVararg:true,children:[worker],constants:s("print","hole"),instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),
  ...[1,0].flatMap(flag=>[a("MOVE",2,0),a("LOADB",3,flag),j("LOADN",4,10),a("LOADNIL",5),j("LOADK",6,1),a("LOADNIL",7),
    a("CALL",2,6,3),a("GETGLOBAL",1),0,a("CALL",1,3,1)]),a("RETURN",0,1),
]};
writeFileSync(new URL("vararg-call.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
