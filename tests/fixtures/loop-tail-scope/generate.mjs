import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const worker={numParams:2,numUpvalues:0,maxStackSize:8,constants:[{kind:"number",value:1},{kind:"number",value:2}],instructions:[
  a("LENGTH",2,1),j("LOADN",3,0),j("JUMPIFNOTLT",3,22),2,
  j("LOADN",2,0),a("ADDK",2,2,0),a("GETTABLE",3,1,2),j("JUMPXEQKN",3,7),0x80000001,
  j("LOADN",4,100),a("ADD",0,0,4),a("NEWTABLE",1),0,a("LENGTH",2,1),j("JUMP",0,13),
  a("LENGTH",3,1),j("JUMPIFLE",3,4),2,j("JUMPBACK",0,0),a("ADDK",2,2,0),j("JUMP",0,-15),
  a("NEWTABLE",1),0,a("LENGTH",2,1),j("JUMP",0,3),a("ADDK",0,0,0),j("JUMP",0,-6),a("NOP",0),
  a("MOVE",1,2),a("RETURN",0,3),
]};
const root={numParams:0,numUpvalues:0,maxStackSize:10,isVararg:true,children:[worker],
  constants:[{kind:"string",value:"print"}],instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),
  ...[[1,2,3],[1],[]].flatMap(list=>[a("MOVE",1,0),j("LOADN",2,0),a("NEWTABLE",3),0,
    ...list.flatMap((v,i)=>[j("LOADN",4,v),a("SETTABLEN",4,3,i)]),a("CALL",1,3,3),
    a("GETGLOBAL",3),0,a("MOVE",4,1),a("MOVE",5,2),a("LOADNIL",6),a("CALL",3,4,1)]),
  a("RETURN",0,1)]};
writeFileSync(new URL("loop-tail.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
