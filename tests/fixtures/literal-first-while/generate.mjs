import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function root(control){
  const code=[],labels=new Map(),fix=[];
  const put=(...words)=>code.push(...words),mark=(name)=>labels.set(name,code.length);
  const jump=(op,A,label,aux)=>{fix.push([code.length,op,A,label]);put(0);if(aux!==undefined)put(aux);};
  put(j("LOADN",2,control?1:6),j("LOADN",0,0),j("LOADN",1,control?4:1));
  jump("JUMP",0,"body");
  mark("head");jump("JUMPXEQKN",1,"done",0);
  mark("body");put(a("ADDK",1,1,1),a("ADDK",0,0,1));jump("JUMPIFLE",2,"done",0);
  jump("JUMPBACK",0,"head");
  mark("done");put(a("GETGLOBAL",1),2,a("MOVE",2,0),a("LOADNIL",3),a("CALL",1,3,1),a("RETURN",0,1));
  for(const [pc,op,A,label] of fix)code[pc]=j(op,A,labels.get(label)-pc-1);
  return {maxStackSize:4,numParams:0,numUpvalues:0,constants:[{kind:"number",value:4},{kind:"number",value:1},{kind:"string",value:"print"}],instructions:code};
}
for(const [id,control] of [["literal-first-while",false],["literal-while-must-bypass",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(control),{version:6,typesVersion:1}));
}
