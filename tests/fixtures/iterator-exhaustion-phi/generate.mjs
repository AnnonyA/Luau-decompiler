import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType,Opcode} from "../../../dist/decode/Opcode.js";

const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function worker(overwrite,closedCapture){
  const code=[], labels=new Map(), fix=[];
  const add=(...words)=>code.push(...words);
  const label=name=>labels.set(name,code.length);
  const jump=(op,reg,target,aux)=>{fix.push([code.length,op,reg,target]);add(0);if(aux!==undefined)add(aux);};
  const capture={maxStackSize:1,numParams:0,numUpvalues:1,instructions:[a("GETUPVAL",0,0),a("RETURN",0,2)]};
  if(closedCapture)add(j("LOADN",5,123),j("NEWCLOSURE",3,0),a("CAPTURE",CaptureType.REF,5),a("CLOSEUPVALS",5));
  add(a("GETGLOBAL",4),0,a("NEWTABLE",6),2,j("LOADN",7,1),a("MOVE",8,0),a("SETLIST",6,7,3),1,
    j("LOADN",7,0),a("MOVE",8,6),a("LOADNIL",9),a("LOADNIL",10));
  jump("FORGPREP",8,"latch1");
  label("body1");
  add(j("LOADN",13,2));jump("JUMPIFNOTLT",13,"latch1",12);
  add(a("MOVE",5,12));
  label("after1");
  add(a("NEWTABLE",7),1,a("MOVE",8,1),a("SETLIST",7,8,2),1,
    j("LOADN",8,0),a("MOVE",9,7),a("LOADNIL",10),a("LOADNIL",11));
  jump("FORGPREP",9,"latch2");
  label("body2");add(j("LOADN",14,2));jump("JUMPIFNOTLT",14,"latch2",13);
  add(a("MOVE",6,13),a("LOADNIL",7),a("CALL",4,4,1),
    a("GETGLOBAL",4),0,a("NEWTABLE",5),0,j("LOADN",6,17));
  label("join");add(a("SETLIST",5,6,2),1,j("LOADN",6,9),a("GETTABLEN",5,5,0),a("CALL",4,3,1));
  if(closedCapture)add(a("GETGLOBAL",4),0,a("MOVE",5,3),a("CALL",5,1,2),a("CALL",4,2,1));
  add(a("RETURN",0,1));
  label("latch2");jump("FORGLOOP",9,"body2",2);
  if(overwrite)add(j("LOADN",5,77));
  add(j("LOADN",6,0),a("LOADNIL",7),a("CALL",4,4,1),a("GETGLOBAL",4),0,a("NEWTABLE",5),0,j("LOADN",6,17));jump("JUMP",0,"join");
  label("latch1");jump("FORGLOOP",8,"body1",2);
  add(j("LOADN",5,-1));jump("JUMP",0,"after1");
  for(const [pc,op,reg,target] of fix)code[pc]=j(op,reg,labels.get(target)-pc-1);
  return {numParams:2,numUpvalues:0,maxStackSize:15,children:closedCapture?[capture]:[],constants:[{kind:"string",value:"print"}],instructions:code};
}
const root=(overwrite,closedCapture)=>({numParams:0,numUpvalues:0,maxStackSize:4,children:[worker(overwrite,closedCapture)],instructions:[
  j("NEWCLOSURE",0,0),
  ...[[4,1],[3,5],[1,1]].flatMap(([left,right])=>[a("MOVE",1,0),j("LOADN",2,left),j("LOADN",3,right),a("CALL",1,3,1)]),
  a("RETURN",0,1)
]});
for(const [id,overwrite,closed] of [["iterator-exhaustion-phi",false,false],
  ["iterator-exhaustion-overwrite",true,false],["iterator-exhaustion-closed",false,true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(overwrite,closed),{version:6,typesVersion:1}));
}
