import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0)=>abc(Opcode[op],A,B,C), j=(op,A,D)=>ad(Opcode[op],A,D);
const reader={maxStackSize:3,numParams:0,numUpvalues:2,instructions:[
  a("GETUPVAL",0,0),a("GETUPVAL",1,1),a("LOADNIL",2),a("RETURN",0,4),
]};
const packet=[j("NEWCLOSURE",5,0),a("CAPTURE",CaptureType.REF,0),a("CAPTURE",CaptureType.VAL,4)];
const worker={maxStackSize:6,numParams:1,numUpvalues:0,children:[reader],
  constants:[{kind:"number",value:1}], instructions:[
    a("NEWTABLE",1),0,j("LOADN",2,2),j("LOADN",3,1),j("LOADN",4,1),j("FORNPREP",2,11),
    ...packet,a("ADDK",0,0,0),a("SETTABLE",5,1,4),j("FORNLOOP",2,1),j("JUMP",0,4),
    ...packet,j("JUMP",0,-8),a("CLOSEUPVALS",0),a("RETURN",1,2),
  ]};
const root={maxStackSize:6,numParams:0,numUpvalues:0,isVararg:true,children:[worker],
  constants:[{kind:"string",value:"print"}],instructions:[
    a("PREPVARARGS",0),j("NEWCLOSURE",0,0),j("LOADN",1,100),a("CALL",0,2,2),
    a("GETTABLEN",1,0,0),a("GETTABLEN",2,0,1),j("JUMPIFEQ",1,2),2,
    a("LOADB",2,0,1),a("LOADB",2,1),a("GETGLOBAL",1),0,a("CALL",1,2,1),
    ...[0,1].flatMap(i=>[a("GETTABLEN",2,0,i),a("CALL",2,1,4),a("GETGLOBAL",1),0,a("CALL",1,4,1)]),
    a("RETURN",0,1),
  ]};
writeFileSync(new URL("shared-fresh.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
