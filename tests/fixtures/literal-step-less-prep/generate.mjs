import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const str = value => ({kind:"string",value});
const numbers = [[2,1,1],[0,1,1],[1,-1,2],[2,-1,1],[1,0,1],[NaN,1,1],[1,1,NaN],[1,NaN,1]];
const worker = values => ({
  maxStackSize:5,numParams:0,numUpvalues:0,
  constants:[...values.map(value=>({kind:"number",value})),str("print"),str("body")],
  instructions:[
    j("LOADK",0,0),j("LOADK",1,1),j("LOADK",2,2),j("FORNPREP",0,4),
    a("GETGLOBAL",3),3,j("LOADK",4,4),a("CALL",3,2,1),
    j("LOADN",0,43),a("LOADNIL",1),a("RETURN",0,3),
  ],
});
const root = {
  maxStackSize:3,numParams:0,numUpvalues:0,children:numbers.map(worker),constants:[str("print")],
  instructions:[
    ...numbers.flatMap((_,index)=>[a("GETGLOBAL",0),0,j("NEWCLOSURE",1,index),a("CALL",1,1,3),a("CALL",0,3,1)]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("literal-step-less-prep.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
