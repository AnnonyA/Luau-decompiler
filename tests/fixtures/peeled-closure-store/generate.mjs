import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType, Opcode} from "../../../dist/decode/Opcode.js";
const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const closure = {
  maxStackSize: 3, numUpvalues: 1, numParams: 1,
  instructions:[a("GETUPVAL",1,0), a("MUL",0,0,1), a("RETURN",0,2)],
};
const build = (different) => ({
  maxStackSize: 6, numUpvalues: 0, numParams: 0, children:[closure],
  instructions:[
    a("NEWTABLE",0),0,j("LOADN",1,3),j("LOADN",2,1),j("LOADN",3,1),j("FORNPREP",1,9),
    j("NEWCLOSURE",4,0),a("CAPTURE",CaptureType.VAL,3),
    a("SETTABLE",4,0,3),j("FORNLOOP",1,1),j("JUMP",0,4),
    j("NEWCLOSURE",4,0),a("CAPTURE",CaptureType.VAL,different?2:3),a("SETTABLE",4,0,3),j("JUMP",0,-6),
    a("RETURN",0,2),
  ],
});
const root = different => ({
  maxStackSize:12, numUpvalues:0, numParams:0, isVararg:true, children:[build(different)],
  constants:[{kind:"string",value:"print"}],
  instructions:[
    a("PREPVARARGS",0),j("NEWCLOSURE",0,0),a("MOVE",1,0),a("CALL",1,1,2),
    a("MOVE",2,0),a("CALL",2,1,2),
    a("GETTABLEN",3,1,1),a("GETTABLEN",4,2,1),a("GETTABLEN",5,1,0),
    j("JUMPIFEQ",3,2),4,a("LOADB",6,0,1),a("LOADB",6,1),
    j("JUMPIFEQ",3,2),5,a("LOADB",7,0,1),a("LOADB",7,1),
    a("MOVE",8,3),j("LOADN",9,21),a("CALL",8,2,2),
    a("GETTABLEN",9,2,2),j("LOADN",10,7),a("CALL",9,2,2),
    a("GETGLOBAL",5),0,a("LOADNIL",10),a("CALL",5,6,1),a("RETURN",0,1),
  ],
});
for(const [id,different] of [["peeled-closure-store",false],["different-closure-store",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(different),{version:6,typesVersion:1}));
}
