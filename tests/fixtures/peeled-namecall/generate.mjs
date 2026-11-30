import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const packet=[a("NAMECALL",5,0),0,a("CALL",5,2,2)];
const worker={maxStackSize:7,numParams:1,numUpvalues:0,constants:[{kind:"string",value:"len"}],instructions:[
 j("LOADN",1,0),j("LOADN",2,2),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,10),
 ...packet,a("ADD",1,1,5),j("FORNLOOP",2,1),j("JUMP",0,4),...packet,j("JUMP",0,-7),
 a("LOADNIL",2),a("RETURN",1,3),
]};
const root={maxStackSize:4,numParams:0,numUpvalues:0,isVararg:true,children:[worker],
 constants:[{kind:"string",value:"print"},{kind:"string",value:"abc"}],instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",1,0),j("LOADK",2,1),a("CALL",1,2,3),
  a("GETGLOBAL",0),0,a("CALL",0,3,1),a("RETURN",0,1),
 ]};
writeFileSync(new URL("peeled-namecall.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
