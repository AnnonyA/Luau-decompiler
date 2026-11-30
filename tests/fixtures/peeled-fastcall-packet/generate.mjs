import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {BuiltinFunction,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
const packet=[a("FASTCALL2",BuiltinFunction.MATH_MIN,4,5),0,
  a("MOVE",6,4),a("MOVE",7,0),j("GETIMPORT",5,2),0x80000400,a("CALL",5,3,2)];
const worker={maxStackSize:8,numParams:1,numUpvalues:0,constants:[...s("math","min"),{kind:"import",path:["math","min"]}],instructions:[
  j("LOADN",1,0),j("LOADN",2,3),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,19),
  ...packet,a("NOP",0),a("ADD",1,1,5),j("FORNLOOP",2,1),j("JUMP",0,8),
  ...packet,j("JUMP",0,-11),a("LOADNIL",2),a("RETURN",1,3),
]};
const fallback={maxStackSize:6,numParams:2,numUpvalues:0,constants:s("print","fallback"),instructions:[
  a("GETGLOBAL",2),0,j("LOADK",3,1),a("MOVE",4,0),a("MOVE",5,1),a("CALL",2,4,1),
  j("LOADN",2,10),a("MUL",0,0,2),a("ADD",0,0,1),a("RETURN",0,2),
]};
const run=[a("MOVE",2,0),j("LOADN",3,2),a("CALL",2,2,3),a("GETGLOBAL",1),0,a("CALL",1,3,1)];
const root={maxStackSize:5,numParams:0,numUpvalues:0,isVararg:true,children:[worker,fallback],constants:s("print","getfenv","math","min"),instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),...run,a("GETGLOBAL",1),1,a("CALL",1,1,2),
  a("NEWTABLE",1),0,j("NEWCLOSURE",2,1),a("SETTABLEKS",2,1),3,a("SETGLOBAL",1),2,...run,a("RETURN",0,1),
]};
writeFileSync(new URL("peeled-fastcall.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
