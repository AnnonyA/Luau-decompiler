import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode, CaptureType} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const number = value => ({kind:"number",value});
const str = value => ({kind:"string",value});
const counter = {
  maxStackSize:1,numParams:0,numUpvalues:1,constants:[number(1)],
  instructions:[a("GETUPVAL",0),a("ADDK",0,0,0),a("SETUPVAL",0),a("RETURN",0,2)],
};
function worker(peeled, fresh = true) {
  const prep=peeled ? [a("ADDK",1,1,0),a("MULK",2,1,1)] : [j("LOADK",2,0)];
  const code=[a("NEWTABLE",0),0,j("LOADN",1,0),...prep];
  const head=code.length;
  if(!peeled)code.push(a("ADD",1,1,2),a("MULK",2,1,1));
  code.push(a("LENGTH",4,0),a("ADDK",3,4,0),j("NEWCLOSURE",4,0),a("CAPTURE",CaptureType.REF,2),
    a("SETTABLE",4,0,3),j("LOADN",5,6));
  const branch=code.length;
  code.push(0,2,...(fresh ? [a("CLOSEUPVALS",2)] : []),...prep);
  code.push(j("JUMP",0,head-code.length-1));
  code[branch]=j("JUMPIFLE",5,code.length-branch-1);
  code.push(a("CLOSEUPVALS",2),a("RETURN",0,2));
  return {maxStackSize:6,numParams:0,numUpvalues:0,children:[{...counter}],constants:[number(1),number(2)],instructions:code};
}
const root={
  maxStackSize:8,numParams:0,numUpvalues:0,children:[worker(false),worker(true),worker(false,false)],constants:[str("print")],
  instructions:[
    ...[0,1,2].flatMap(i=>[
      j("NEWCLOSURE",0,i),a("CALL",0,1,2),a("GETGLOBAL",1),0,a("LENGTH",2,0),
      ...[0,0,1,2].flatMap((index,n)=>[a("GETTABLEN",3+n,0,index),a("CALL",3+n,1,2)]),
      a("LOADNIL",7),a("CALL",1,7,1),
    ]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("captured-loop-scratch.luauc",import.meta.url),writeBytecode(root,{version:6,typesVersion:1}));
