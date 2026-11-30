import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const strings = (...values) => values.map(value=>({kind:"string",value}));
const worker = {
  maxStackSize: 7, numParams: 2, numUpvalues: 0, constants: strings("print","body","tail","after"),
  instructions: [
    a("MOVE",2,0),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,17),
    j("JUMPIFNOT",1,4),a("GETGLOBAL",5),0,j("LOADK",6,1),a("CALL",5,2,1),
    a("GETGLOBAL",5),0,j("LOADK",6,2),a("CALL",5,2,1),
    a("GETGLOBAL",5),0,j("LOADK",6,3),a("CALL",5,2,1),
    j("LOADN",2,43),a("LOADNIL",3),a("RETURN",2,3),
    j("FORNLOOP",2,-17),a("GETGLOBAL",5),0,j("LOADK",6,2),a("CALL",5,2,1),j("JUMP",0,-13),
  ],
};
const root = {
  maxStackSize: 5, numParams: 0, numUpvalues: 0, children: [worker], constants: strings("print"),
  instructions: [
    j("NEWCLOSURE",0,0),
    ...[[2,1],[2,0],[0,1]].flatMap(([limit,path])=>[
      a("GETGLOBAL",1),0,a("MOVE",2,0),j("LOADN",3,limit),a("LOADB",4,path),a("CALL",2,3,3),a("CALL",1,3,1),
    ]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("shared-prep-exit.luauc", import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
