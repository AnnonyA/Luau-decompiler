import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function worker(skipFirst){
  const code=[],labels=new Map(),fix=[];
  const add=(...words)=>code.push(...words);
  const label=name=>labels.set(name,code.length);
  const jump=(op,reg,target,aux)=>{fix.push([code.length,op,reg,target]);add(0);if(aux!==undefined)add(aux);};
  const update=()=>add(j("LOADK",3,1),a("ADD",1,1,3));
  add(j("LOADN",1,skipFirst?1:0));update();
  label("work");add(a("GETGLOBAL",3),0,a("MOVE",4,1),a("CALL",3,2,1));
  label("test");jump("JUMPIFLE",0,"done",1);
  label("update");update();add(j("LOADK",3,2));jump("JUMPIFEQ",1,"test",3);jump("JUMP",0,"work");
  label("done");add(a("GETGLOBAL",3),0,j("LOADN",4,99),a("LOADNIL",5),a("CALL",3,3,1),a("RETURN",0,1));
  for(const [pc,op,reg,target] of fix)code[pc]=j(op,reg,labels.get(target)-pc-1);
  return {numParams:1,numUpvalues:0,maxStackSize:6,constants:[
    {kind:"string",value:"print"},{kind:"number",value:1},{kind:"number",value:2}],instructions:code};
}
function root(skip){
  return {numParams:0,numUpvalues:0,maxStackSize:3,children:[worker(skip)],instructions:[
    j("NEWCLOSURE",0,0),a("MOVE",1,0),j("LOADN",2,skip?2:5),a("CALL",1,2,1),a("RETURN",0,1)]};
}
for(const [id,skipped] of [["repeat-known-first-guard",false],["repeat-first-guard-control",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(skipped),{version:6,typesVersion:1}));
}
