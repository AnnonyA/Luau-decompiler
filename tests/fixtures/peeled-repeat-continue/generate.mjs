import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const str = value => ({kind:"string",value});
const worker={
  maxStackSize:5,numParams:1,numUpvalues:0,
  constants:[{kind:"number",value:1},{kind:"number",value:2},str("print")],
  instructions:[
    j("LOADN",1,0),a("ADDK",1,1,0),j("JUMPXEQKN",1,6),1,
    a("GETGLOBAL",2),2,a("MOVE",3,1),a("CALL",2,2,1),a("NOP",0),
    j("JUMPIFLE",0,5),1,a("ADDK",1,1,0),j("JUMPXEQKN",1,-4),1,j("JUMP",0,-11),
    a("LOADNIL",2),a("RETURN",1,3),
  ],
};
const root={
  maxStackSize:4,numParams:0,numUpvalues:0,children:[worker],constants:[str("print")],
  instructions:[
    j("NEWCLOSURE",0,0),...[5,1,2].flatMap(n=>[a("GETGLOBAL",1),0,a("MOVE",2,0),j("LOADN",3,n),a("CALL",2,2,3),a("CALL",1,3,1)]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("peeled-repeat-continue.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
