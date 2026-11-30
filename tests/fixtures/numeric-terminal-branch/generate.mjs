import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const worker={numParams:2,numUpvalues:0,maxStackSize:10,instructions:[
  a("LOADNIL",2),a("LENGTH",3,0),j("LOADN",4,1),a("ADD",5,1,4),j("FORNPREP",3,13),
  a("GETTABLE",6,0,5),j("JUMPIFNOT",6,10),a("MOVE",2,5),a("LOADNIL",7),j("JUMPIFEQ",2,3),7,
  a("MOVE",6,2),a("RETURN",6,3),j("LOADN",6,99),a("LOADNIL",7),a("RETURN",6,3),a("NOP",0),
  j("FORNLOOP",3,-13),a("LOADNIL",7),j("JUMPIFEQ",2,-7),7,j("JUMP",0,-11),
]};
const root={numParams:0,numUpvalues:0,maxStackSize:10,isVararg:true,children:[worker],
  constants:[{kind:"string",value:"print"}],instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),a("NEWTABLE",1),0,
  ...[0,1,1].flatMap((v,i)=>[a("LOADB",7,v),a("SETTABLEN",7,1,i)]),
  ...[0,2,3].flatMap(from=>[a("MOVE",2,0),a("MOVE",3,1),j("LOADN",4,from),a("CALL",2,3,3),
    a("GETGLOBAL",4),0,a("MOVE",5,2),a("MOVE",6,3),a("CALL",4,3,1)]),
  a("RETURN",0,1)]};
writeFileSync(new URL("terminal.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
