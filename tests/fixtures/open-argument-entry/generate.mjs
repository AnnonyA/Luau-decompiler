import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(value)=>({kind:"string",value});
const producer={numParams:0,numUpvalues:0,maxStackSize:4,constants:[s("print"),s("producer"),s("value")],
  instructions:[a("GETGLOBAL",0),0,j("LOADK",1,1),a("CALL",0,2,1),
    a("LOADNIL",0),j("LOADK",1,2),a("LOADNIL",2),a("RETURN",0,4)]};
const consumer={numParams:0,numUpvalues:0,maxStackSize:8,isVararg:true,constants:[s("print"),s("consumer")],
  instructions:[a("PREPVARARGS",0),a("GETGLOBAL",0),0,j("LOADK",1,1),a("GETVARARGS",2,0),a("CALL",0,0,1),a("RETURN",0,1)]};
const worker={numParams:3,numUpvalues:0,maxStackSize:9,
  instructions:[a("MOVE",3,2),j("JUMPIF",0,4),j("LOADN",4,10),a("MOVE",5,1),a("CALL",5,1,0),
    j("JUMP",0,3),j("LOADN",4,20),a("MOVE",5,1),a("CALL",5,1,0),a("CALL",3,0,1),a("RETURN",0,1)]};
const root={numParams:0,numUpvalues:0,maxStackSize:9,isVararg:true,children:[worker,producer,consumer],
  instructions:[a("PREPVARARGS",0),j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),j("NEWCLOSURE",2,2),
    ...[0,1].flatMap(flag=>[a("MOVE",3,0),a("LOADB",4,flag),a("MOVE",5,1),a("MOVE",6,2),a("CALL",3,4,1)]),
    a("RETURN",0,1)]};
writeFileSync(new URL("pack.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
