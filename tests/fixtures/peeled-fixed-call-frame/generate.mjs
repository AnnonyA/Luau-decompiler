import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
const packet=[
  j("GETIMPORT",5,3),0x40000000,j("LOADK",6,1),j("LOADN",9,1),j("LOADN",10,2),
  a("NAMECALL",7,0),2,a("CALL",7,4,2),a("MOVE",8,4),a("CALL",5,4,1),
];
const worker={maxStackSize:11,numParams:1,numUpvalues:0,
 constants:[...s("print","item","sub"),{kind:"import",path:["print"]}],instructions:[
  j("LOADN",2,2),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,23),
  ...packet,j("FORNLOOP",2,1),j("JUMP",0,11),...packet,j("JUMP",0,-13),
  j("LOADN",5,99),a("LOADNIL",6),a("RETURN",5,3),
 ]};
const root={maxStackSize:3,numParams:0,numUpvalues:0,isVararg:true,children:[worker],constants:s("print","abcd"),instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",1,0),j("LOADK",2,1),a("CALL",1,2,3),
  a("GETGLOBAL",0),0,a("CALL",0,3,1),a("RETURN",0,1),
]};
writeFileSync(new URL("fixed-call-frame.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
