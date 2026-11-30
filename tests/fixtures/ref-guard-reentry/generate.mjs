import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {CaptureType,Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const c=(kind,value)=>({kind,value});
function build(different){
  const code=[], labels=new Map(), fix=[];
  const put=(...words)=>code.push(...words), mark=(name)=>labels.set(name,code.length);
  const jump=(op,A,label,aux)=>{fix.push([code.length,op,A,label]);put(0);if(aux!==undefined)put(aux);};
  const packet=(key)=>{
    put(a("MOVE",3,2),j("NEWCLOSURE",4,0),a("CAPTURE",CaptureType.REF,3),a("GETGLOBAL",5),key);
    jump("JUMPIFNOT",5,"body");
  };
  put(a("MOVE",2,0));packet(0);jump("JUMP",0,"check");
  mark("body");put(a("ADDK",2,2,2),a("MODK",5,2,3),j("LOADN",6,0));
  jump("JUMPIFNOTEQ",5,"check",6);put(a("MOVE",6,4),a("CALL",6,1,1));
  mark("check");put(j("LOADN",5,10));jump("JUMPIFLT",5,"done",3);
  put(a("CLOSEUPVALS",3));packet(different?1:0);jump("JUMP",0,"check");
  mark("done");put(a("CLOSEUPVALS",3),a("LOADNIL",3),a("RETURN",2,3));
  for(const [pc,op,A,label] of fix)code[pc]=j(op,A,labels.get(label)-pc-1);
  const child={maxStackSize:1,numParams:0,numUpvalues:1,constants:[c("number",10)],instructions:[
    a("GETUPVAL",0,0),a("ADDK",0,0,0),a("SETUPVAL",0,0),a("RETURN",0,1),
  ]};
  return {maxStackSize:7,numParams:1,numUpvalues:0,children:[child],constants:[
    c("string","testRefGate"),c("string","otherRefGate"),c("number",1),c("number",2),
  ],instructions:code};
}
const root=(different)=>({maxStackSize:4,numParams:0,numUpvalues:0,children:[build(different)],constants:[
  c("string","print"),c("string","testRefGate"),c("string","otherRefGate"),
],instructions:[
  j("NEWCLOSURE",0,0),a("LOADB",1,0),a("SETGLOBAL",1),1,a("LOADB",1,different?1:0),a("SETGLOBAL",1),2,
  a("GETGLOBAL",1),0,a("MOVE",2,0),j("LOADN",3,different?10:0),a("CALL",2,2,3),a("CALL",1,3,1),
  a("LOADB",1,1),a("SETGLOBAL",1),1,a("GETGLOBAL",1),0,a("MOVE",2,0),j("LOADN",3,11),a("CALL",2,2,3),a("CALL",1,3,1),a("RETURN",0,1),
]});
for(const [id,different] of [["ref-guard-reentry",false],["different-ref-guard",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(different),{version:6,typesVersion:1}));
}
