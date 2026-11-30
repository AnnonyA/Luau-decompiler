import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function worker(different){
  const code=[],labels=new Map(),fix=[];
  const add=(...words)=>code.push(...words),label=name=>labels.set(name,code.length);
  const jump=(op,A,target,aux)=>{fix.push([code.length,op,A,target]);add(0);if(aux!==undefined)add(aux);};
  label("head");add(a("GETUPVAL",2,0));
  label("check");jump("JUMPIFNOTLE",2,"done",0);
  add(a("GETGLOBAL",3),0,a("MOVE",4,2),a("CALL",3,2,1),
      j("LOADN",3,1),a("ADD",2,2,3),a("SETUPVAL",2,0),j("LOADN",3,2));
  jump("JUMPIFEQ",2,"back",3);
  add(a("GETUPVAL",2,different?1:0));jump("JUMP",0,"check");
  label("back");jump("JUMPBACK",0,"head");
  label("done");add(a("GETGLOBAL",3),0,j("LOADN",4,99),a("LOADNIL",5),a("CALL",3,3,1),a("RETURN",0,1));
  for(const [pc,op,reg,target] of fix)code[pc]=j(op,reg,labels.get(target)-pc-1);
  return {maxStackSize:6,numParams:1,numUpvalues:2,constants:[{kind:"string",value:"print"}],instructions:code};
}
const root=different=>({numParams:0,numUpvalues:0,maxStackSize:4,children:[worker(different)],instructions:[
  j("LOADN",0,different?2:1),j("LOADN",1,5),j("NEWCLOSURE",2,0),a("CAPTURE",CaptureType.REF,0),a("CAPTURE",CaptureType.VAL,1),
  j("LOADN",3,3),a("CALL",2,2,1),a("CLOSEUPVALS",0),a("RETURN",0,1),
]});
for(const [id,different] of [["shared-upvalue-header",false],["different-upvalue-header",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(different),{version:6,typesVersion:1}));
}
