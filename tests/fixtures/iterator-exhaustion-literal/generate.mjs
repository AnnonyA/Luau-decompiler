import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const code=[], labels=new Map(), fix=[];
const add=(...words)=>code.push(...words);
const label=name=>labels.set(name,code.length);
const jump=(op,reg,target,aux)=>{
  fix.push([code.length,op,reg,target]); add(0); if(aux!==undefined)add(aux);
};
add(a("GETGLOBAL",4),0,a("NEWTABLE",6),3,j("LOADN",7,1),j("LOADN",8,3),j("LOADN",9,4),
  a("SETLIST",6,7,4),1,j("LOADN",7,0),a("MOVE",8,6),a("LOADNIL",9),a("LOADNIL",10));
jump("FORGPREP",8,"latch1");
label("body1"); add(j("LOADN",13,2)); jump("JUMPIFNOTLT",13,"latch1",12); add(a("MOVE",7,12));
label("after1");
add(j("LOADK",19,1),a("SUB",5,7,19),a("NEWTABLE",7),1,a("MOVE",8,0),a("SETLIST",7,8,2),1,
  j("LOADK",8,2),a("MOVE",9,7),a("LOADNIL",10),a("LOADNIL",11));
jump("FORGPREP",9,"latch2");
label("body2"); add(j("LOADN",14,2)); jump("JUMPIFNOTLT",14,"latch2",13);
add(a("MOVE",8,13),j("LOADK",19,1),a("SUB",6,8,19),a("NEWTABLE",8),1,j("LOADN",9,9));
label("join");
add(a("SETLIST",8,9,2),1,j("LOADN",7,-11),a("LOADNIL",8),a("CALL",4,5,1),a("RETURN",0,1));
label("latch2"); jump("FORGLOOP",9,"body2",2);
add(j("LOADK",19,1),a("SUB",6,8,19),a("NEWTABLE",8),1,j("LOADN",9,9)); jump("JUMP",0,"join");
label("latch1"); jump("FORGLOOP",8,"body1",2); jump("JUMP",0,"after1");
for (const [i,op,A,target] of fix) code[i]=j(op,A,labels.get(target)-i-1);
const worker={maxStackSize:20,numParams:1,numUpvalues:0,constants:[
  {kind:"string",value:"print"},{kind:"number",value:10},{kind:"number",value:0},
],instructions:code};
const root={maxStackSize:3,numParams:0,numUpvalues:0,children:[worker],instructions:[
  j("NEWCLOSURE",0,0),a("MOVE",1,0),j("LOADN",2,1),a("CALL",1,2,1),
  a("MOVE",1,0),j("LOADN",2,3),a("CALL",1,2,1),a("RETURN",0,1),
]};
writeFileSync(new URL("iterator-exhaustion-literal.luauc", import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
