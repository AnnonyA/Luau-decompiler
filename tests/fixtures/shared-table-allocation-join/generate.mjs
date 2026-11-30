import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
const allocate=[a("NEWTABLE",2,1),4,j("LOADK",3,2)];
const worker={maxStackSize:9,numParams:2,numUpvalues:0,constants:s("print","only-first","entry","keyed"),instructions:[
  j("JUMPIFNOT",0,8),a("GETGLOBAL",6),0,j("LOADK",7,1),a("CALL",6,2,1),...allocate,j("JUMP",0,3),
  ...allocate,j("LOADK",4,3),a("SETTABLE",4,2,3),
  j("LOADN",3,100),j("LOADN",4,200),a("SETLIST",2,3,3),1,
  a("MOVE",3,1),a("CALL",3,1,0),a("SETLIST",2,3,0),3,
  a("GETTABLEKS",3,2),2,
  ...[0,1,2,3,4].map(i=>a("GETTABLEN",i+4,2,i)),a("RETURN",3,7),
]};
const producer={maxStackSize:3,numParams:0,numUpvalues:0,instructions:[
  a("LOADNIL",0),j("LOADN",1,17),a("LOADNIL",2),a("RETURN",0,4),
]};
const root={maxStackSize:9,numParams:0,numUpvalues:0,isVararg:true,children:[worker,producer],constants:s("print"),instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),
  ...[1,0].flatMap(flag=>[a("MOVE",3,0),a("LOADB",4,flag),a("MOVE",5,1),a("CALL",3,3,7),
    a("GETGLOBAL",2),0,a("CALL",2,7,1)]),a("RETURN",0,1),
]};
writeFileSync(new URL("table-allocation-join.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
