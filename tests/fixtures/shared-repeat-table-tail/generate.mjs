import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function worker(different){
  const code=[], labels=new Map(), jumps=[];
  const tag=name=>labels.set(name,code.length);
  const add=(...words)=>code.push(...words);
  const jump=(op,reg,dest)=>{jumps.push([code.length,op,reg,dest]);add(0);};
  const store=(key)=>add(a("ADDK",4,3,0),j("LOADK",5,key),a("SETTABLE",5,1,4));
  add(a("NEWTABLE",1),0,j("LOADN",6,2)); jump("JUMPIFNOT",0,"first");
  add(j("LOADN",2,1),a("LENGTH",3,1)); store(different?2:1); jump("JUMP",0,different?"done":"check");
  tag("check"); jump("JUMPIFEQ",2,"done");add(6);
  add(a("ADDK",2,2,0),a("LENGTH",3,1));jump("JUMP",0,"store");
  tag("first");add(j("LOADN",2,1),a("LENGTH",3,1));
  tag("store");store(1);jump("JUMP",0,"check");
  tag("done"); add(a("GETTABLEN",2,1,0),a("GETTABLEN",3,1,1),a("LOADNIL",4),a("RETURN",2,4));
  for (const [pc,op,reg,dest] of jumps)code[pc]=j(op,reg,labels.get(dest)-pc-1);
  return {numParams:1,numUpvalues:0,maxStackSize:7,constants:[{kind:"number",value:1},{kind:"string",value:"r"},{kind:"string",value:"left"}],instructions:code};
}
function splitWorker(){
  const code=[], labels=new Map(), jumps=[];
  const tag=name=>labels.set(name,code.length);
  const add=(...words)=>code.push(...words);
  const jump=(op,reg,dest)=>{jumps.push([code.length,op,reg,dest]);add(0);};
  const update=()=>add(a("ADDK",2,2,0),a("LENGTH",3,1));
  add(a("NEWTABLE",1),0,j("LOADN",6,2));jump("JUMPIFNOT",0,"other");
  add(j("LOADN",2,0));tag("cycle");update();jump("JUMP",0,"append");
  tag("other");add(j("LOADN",2,0));update();
  tag("append");add(a("ADDK",4,3,0),j("LOADK",5,1),a("SETTABLE",5,1,4));
  jump("JUMPIFEQ",2,"done");add(6);jump("JUMPBACK",0,"cycle");
  tag("done");add(a("GETTABLEN",2,1,0),a("GETTABLEN",3,1,1),a("LOADNIL",4),a("RETURN",2,4));
  for(const [pc,op,reg,dest] of jumps)code[pc]=j(op,reg,labels.get(dest)-pc-1);
  return {numParams:1,numUpvalues:0,maxStackSize:7,constants:[{kind:"number",value:1},{kind:"string",value:"r"}],instructions:code};
}
function root(different,split){
  return {numParams:0,numUpvalues:0,maxStackSize:5,constants:[{kind:"string",value:"print"}],children:[split?splitWorker():worker(different)],
    instructions:[j("NEWCLOSURE",0,0),a("GETGLOBAL",1),0,a("MOVE",2,0),a("LOADB",3,1),a("CALL",2,2,0),a("CALL",1,0,1),
      a("GETGLOBAL",1),0,a("MOVE",2,0),a("LOADB",3,0),a("CALL",2,2,0),a("CALL",1,0,1),a("RETURN",0,1)]};
}
for(const [id,different,split] of [["shared-repeat-table-tail",false,false],["different-repeat-table-tail",true,false],["split-repeat-table-tail",false,true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(different,split),{version:6,typesVersion:1}));
}
