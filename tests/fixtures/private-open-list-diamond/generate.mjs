import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
const s=(...values)=>values.map(value=>({kind:"string",value}));
function worker(fixed){
  const code=[],labels=new Map(),fix=[];
  const add=(...words)=>code.push(...words),label=name=>labels.set(name,code.length);
  const jump=(op,A,target,aux)=>{fix.push([code.length,op,A,target]);add(0);if(aux!==undefined)add(aux);};
  const build=name=>add(a("MOVE",7,1),j("LOADK",8,name),a("CALL",7,2,fixed?4:0),a("SETLIST",4,5,fixed?6:0),1);
  add(a("NEWTABLE",4),4);
  if(fixed)add(a("MOVE",3,4));
  add(j("LOADN",5,44),j("LOADN",6,2));jump("JUMPIFNOT",0,"other");
  build(1);jump("JUMP",0,"join");
  label("other");build(2);
  label("join");
  add(a("GETGLOBAL",5),0);
  const source=fixed?3:4;
  for(let i=0;i<6;i++)add(a("GETTABLEN",6+i,source,i));
  add(a("CALL",5,7,1));
  if(fixed){
    add(a("GETGLOBAL",5),0);jump("JUMPIFEQ",3,"same",4);
    add(a("LOADB",6,0,1));label("same");add(a("LOADB",6,1),a("CALL",5,2,1));
  }
  add(a("RETURN",0,1));
  for(const [pc,op,A,target] of fix)code[pc]=j(op,A,labels.get(target)-pc-1);
  return {maxStackSize:12,numParams:2,numUpvalues:0,constants:s("print","left","right"),instructions:code};
}
const maker={maxStackSize:4,numParams:1,numUpvalues:0,constants:s("tail"),instructions:[
  a("LOADNIL",1),j("LOADK",2,0),a("LOADNIL",3),a("RETURN",0,5),
]};
const root=fixed=>({maxStackSize:5,numParams:0,numUpvalues:0,children:[worker(fixed),maker],instructions:[
  j("NEWCLOSURE",0,0),j("NEWCLOSURE",1,1),
  ...[1,0].flatMap(flag=>[a("MOVE",2,0),a("LOADB",3,flag),a("MOVE",4,1),a("CALL",2,3,1)]),
  a("RETURN",0,1),
]});
for(const [id,fixed] of [["private-open-list-diamond",false],["observed-fixed-list-diamond",true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(fixed),{version:6,typesVersion:1}));
}
