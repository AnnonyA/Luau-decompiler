import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const root={numParams:0,numUpvalues:0,maxStackSize:10,constants:[{kind:"string",value:"print"}],
  instructions:[a("LOADB",0,1),j("LOADN",5,0),j("LOADN",2,3),j("LOADN",3,1),j("LOADN",4,1),
    j("FORNPREP",2,7),a("ADD",5,5,4),j("FORNLOOP",2,1),j("JUMP",0,4),
    j("JUMPIF",0,-4),j("LOADN",6,100),a("ADD",5,5,6),j("JUMP",0,-6),
    a("GETGLOBAL",6),0,a("MOVE",7,5),a("LOADNIL",8),a("CALL",6,3,1),a("RETURN",0,1)]};
writeFileSync(new URL("invariant.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
