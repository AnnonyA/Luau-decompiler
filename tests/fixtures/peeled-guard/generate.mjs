import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const packet=[a("LOADB",6,1),a("FASTCALL2K",BuiltinFunction.RAWEQUAL,3,5),0,
  a("MOVE",5,3),j("LOADK",6,0),j("GETIMPORT",4,2),0x40100000,a("CALL",4,3,2)];
const root={maxStackSize:7,numParams:0,numUpvalues:0,
 constants:[{kind:"number",value:1},{kind:"string",value:"rawequal"},{kind:"import",path:["rawequal"]},{kind:"string",value:"print"}],
 instructions:[
  j("LOADN",0,0),j("LOADN",1,3),j("LOADN",2,1),j("LOADN",3,1),j("FORNPREP",1,23),
  ...packet,j("JUMPIFNOT",4,1),j("JUMP",0,1),a("ADDK",0,0,0),j("FORNLOOP",1,1),j("JUMP",0,10),
  ...packet,j("JUMPIFNOT",4,-12),j("JUMP",0,-12),
  a("GETGLOBAL",1),3,a("MOVE",2,0),a("LOADNIL",3),a("CALL",1,3,1),a("RETURN",0,1),
 ]};
writeFileSync(new URL("peeled-guard.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
