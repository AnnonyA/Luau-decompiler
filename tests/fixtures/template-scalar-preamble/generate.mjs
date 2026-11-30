import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {encodeE,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const leaf={maxStackSize:1,numParams:0,numUpvalues:0,instructions:[a("RETURN",0,1)]};
const root={maxStackSize:6,numParams:0,numUpvalues:0,children:[leaf],
  constants:[{kind:"closure",protoId:0},{kind:"string",value:"print"}],instructions:[
    j("LOADN",0,0),j("LOADN",1,2),j("LOADN",2,1),j("LOADN",3,1),j("FORNPREP",1,8),
    j("DUPCLOSURE",4,0),j("LOADN",5,5),a("ADD",0,0,5),j("FORNLOOP",1,1),
    encodeE(Opcode.JUMPX,3),j("DUPCLOSURE",4,0),j("LOADN",5,5),j("JUMP",0,-6),
    j("LOADN",4,99),a("GETGLOBAL",2),1,a("MOVE",3,0),a("LOADNIL",5),a("CALL",2,4,1),a("RETURN",0,1),
  ]};
writeFileSync(new URL("template-scalar-preamble.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
