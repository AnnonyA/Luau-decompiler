import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const worker={numParams:3,numUpvalues:0,maxStackSize:12,constants:[{kind:"number",value:1}],instructions:[
  j("JUMPIFNOT",1,13),a("LENGTH",6,0),j("LOADN",8,0),j("JUMPIFNOTLT",1,6),8,
  a("ADD",8,6,1),a("ADDK",10,8,0),j("JUMPIF",10,3),a("MOVE",10,1),j("JUMP",0,1),a("MOVE",10,1),
  j("JUMPIF",10,3),j("LOADN",10,1),j("JUMP",0,1),j("LOADN",10,1),
  a("MOVE",1,10),j("JUMPIFNOT",2,9),a("LENGTH",6,0),j("LOADN",8,0),j("JUMPIFNOTLT",2,4),8,
  a("ADD",8,6,2),a("ADDK",10,8,0),j("JUMPIF",10,1),a("MOVE",10,2),j("JUMPIF",10,3),
  a("LENGTH",10,0),a("MOVE",2,10),j("JUMP",0,1),a("MOVE",2,10),a("RETURN",1,3),
]};
const opt=(register,value)=>value===undefined?a("LOADNIL",register):j("LOADN",register,value);
const root={numParams:0,numUpvalues:0,maxStackSize:9,isVararg:true,children:[worker],
  constants:[{kind:"string",value:"print"}],instructions:[
  a("PREPVARARGS",0),a("NEWTABLE",0),0,
  ...[1,2,3].flatMap((x,i)=>[j("LOADN",7,x),a("SETTABLEN",7,0,i)]),j("NEWCLOSURE",1,0),
  ...[[1,2],[-2,-1],[undefined,undefined]].flatMap(([lo,hi])=>[
    a("MOVE",2,1),a("MOVE",3,0),opt(4,lo),opt(5,hi),a("CALL",2,4,3),
    a("GETGLOBAL",4),0,a("MOVE",5,2),a("MOVE",6,3),a("LOADNIL",7),a("CALL",4,4,1)]),
  a("RETURN",0,1)]};
writeFileSync(new URL("parameter.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));

const killed={...worker,instructions:[...worker.instructions.slice(0,-1), j("LOADN",1,1), a("RETURN",1,3)]};
writeFileSync(new URL("overwritten.luauc",import.meta.url),writeBytecode({...root,children:[killed]},{version:6,typesVersion:1}));
