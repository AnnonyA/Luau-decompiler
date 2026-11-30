import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
const init=[a("NEWTABLE",2),3,a("GETGLOBAL",3),2];
const worker={maxStackSize:8,numParams:1,numUpvalues:0,constants:s("print","only-first","string","byte","abc"),instructions:[
 j("JUMPIFNOT",0,9),a("GETGLOBAL",6),0,j("LOADK",7,1),a("CALL",6,2,1),...init,j("JUMP",0,4),...init,
 a("GETTABLEKS",3,3),3,j("LOADK",4,4),j("LOADN",5,1),j("LOADN",6,3),a("CALL",3,4,0),a("SETLIST",2,3,0),1,
 ...[0,1,2,3].map(i=>a("GETTABLEN",i+3,2,i)),a("RETURN",3,5),
]};
const root={maxStackSize:6,numParams:0,numUpvalues:0,isVararg:true,children:[worker],constants:s("print"),instructions:[
 a("PREPVARARGS",0),j("NEWCLOSURE",0,0),...[1,0].flatMap(flag=>[
   a("MOVE",2,0),a("LOADB",3,flag),a("CALL",2,2,5),a("GETGLOBAL",1),0,a("CALL",1,5,1),
 ]),a("RETURN",0,1),
]};
writeFileSync(new URL("table-lookup-join.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
