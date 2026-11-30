import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const packet=[a("ADDK",2,2,0),j("DUPCLOSURE",3,1),a("CAPTURE",CaptureType.VAL,1),j("LOADN",4,3)];
const leaf={maxStackSize:1,numParams:0,numUpvalues:1,instructions:[a("GETUPVAL",0),a("RETURN",0,2)]};
const worker={maxStackSize:5,numParams:2,numUpvalues:0,children:[leaf],
  constants:[{kind:"number",value:1},{kind:"closure",protoId:0}],instructions:[
    j("JUMPIFNOT",0,9),j("LOADN",2,0),...packet,j("JUMPIFLE",4,11),2,j("JUMPBACK",0,-7),a("NOP",0),
    j("LOADN",2,0),...packet,j("JUMPIFLE",4,2),2,j("JUMP",0,-10),
    j("LOADN",3,0),a("LOADNIL",4),a("RETURN",2,4),
  ]};
const root={maxStackSize:5,numParams:0,numUpvalues:0,isVararg:true,children:[worker],constants:[{kind:"string",value:"print"}],instructions:[
  a("PREPVARARGS",0),j("NEWCLOSURE",0,0),...[1,0].flatMap(flag=>[
    a("MOVE",2,0),a("LOADB",3,flag),j("LOADN",4,17),a("CALL",2,3,4),a("GETGLOBAL",1),0,a("CALL",1,4,1),
  ]),a("RETURN",0,1),
]};
writeFileSync(new URL("private-repeat-gate.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
