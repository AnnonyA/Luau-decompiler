import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const strings=(...xs)=>xs.map(value=>({kind:"string",value}));
const code=[],labels=new Map(), fix=[];
const put=(...words)=>code.push(...words);
const mark=n=>labels.set(n,code.length);
const jump=(op,A,key,aux)=>{fix.push([code.length,op,A,key]);put(0);if(aux!==undefined)put(aux);};
jump("JUMPIF",0,"have");
put(a("LOADB",5,0),j("LOADK",6,0));jump("JUMP",0,"fixed");
mark("have");jump("JUMPIF",1,"check");
put(a("LOADB",5,0),j("LOADK",6,0));jump("JUMP",0,"fixed");
mark("fixed");put(a("RETURN",5,3));
mark("check");put(j("LOADN",4,0));jump("JUMPIFNOTEQ",2,"check2",4);
put(a("LOADB",5,0),a("MOVE",6,3),j("LOADK",7,1),a("CALL",6,2,0));jump("JUMP",0,"open");
mark("check2");put(j("LOADN",4,1));jump("JUMPIFNOTEQ",2,"success",4);
put(a("LOADB",5,0),a("MOVE",6,3),j("LOADK",7,2),a("CALL",6,2,0));jump("JUMP",0,"open");
mark("open");put(a("RETURN",5,0));
mark("success");put(a("LOADB",5,1),j("LOADK",6,3),a("RETURN",5,3));
for(const [pc,op,A,key] of fix)code[pc]=j(op,A,labels.get(key)-pc-1);
const worker={numParams:4,numUpvalues:0,maxStackSize:8,constants:strings("missing","first","second","ok"),instructions:code};
const maker={numParams:1,numUpvalues:0,maxStackSize:5,constants:strings("print","middle"),instructions:[
  a("GETGLOBAL",1),0,a("MOVE",2,0),a("CALL",1,2,1),
  a("LOADNIL",1),j("LOADK",2,1),a("LOADNIL",3),a("RETURN",0,5),
]};
const root={maxStackSize:8,numParams:0,numUpvalues:0,children:[worker,maker],constants:strings("print"),instructions:[
  j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),
  ...[[1,1,0],[1,1,1],[1,1,2],[1,0,0],[0,1,0]].flatMap(([x,y,z])=>[
    a("GETGLOBAL",2),0,a("MOVE",3,0),a("LOADB",4,x),a("LOADB",5,y),j("LOADN",6,z),a("MOVE",7,1),
    a("CALL",3,5,0),a("CALL",2,0,1),
  ]),a("RETURN",0,1),
]};
writeFileSync(new URL("nested-open-return.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
