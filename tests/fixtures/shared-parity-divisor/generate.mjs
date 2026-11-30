import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
function variant(different){
const instructions=[], labels=new Map(), fixes=[];
const put=(...words)=>instructions.push(...words);
const mark=name=>labels.set(name,instructions.length);
const jump=(op,A,tag,aux)=>{fixes.push([instructions.length,op,A,tag]);put(0);if(aux!==undefined)put(aux);};
const prefix=[j("LOADK",2,0),a("ADD",1,1,2)];
put(j("LOADN",1,0));
mark("head"); put(...prefix);
mark("parity");put(j("LOADK",4,1),a("MOD",5,1,4),j("LOADK",4,0));
jump("JUMPIFEQ",5,"odd",4);
put(a("LOADB",6,0));
jump("JUMP",0,"check");
mark("odd");put(a("LOADB",6,1),a("GETGLOBAL",2),2,a("MOVE",3,1),a("CALL",2,2,1));
mark("check");jump("JUMPIFLE",0,"done",1);
jump("JUMPIFNOT",6,"even");
put(j("LOADK",2,different?1:0),a("ADD",1,1,2));jump("JUMP",0,"parity");
mark("even");put(j("LOADN",4,6));jump("JUMPIFLT",4,"done",1);
jump("JUMPBACK",0,"head");
mark("done");put(a("LOADNIL",2),a("RETURN",1,3));
for(const [pc,op,A,tag] of fixes)instructions[pc]=j(op,A,labels.get(tag)-pc-1);
const worker={maxStackSize:7,numParams:1,numUpvalues:0,constants:[
  {kind:"number",value:1},{kind:"number",value:2},{kind:"string",value:"print"},
],instructions};
const root={maxStackSize:4,numParams:0,numUpvalues:0,children:[worker],constants:[{kind:"string",value:"print"}],
instructions:[
  j("NEWCLOSURE",0,0),a("GETGLOBAL",1),0,a("MOVE",2,0),j("LOADN",3,9),a("CALL",2,2,3),a("CALL",1,3,1),a("RETURN",0,1),
]};
return root;
}
for(const [id,different] of [["shared-parity-divisor",false],["different-parity-update",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(variant(different),{version:6,typesVersion:1}));
}
