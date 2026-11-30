import {writeFileSync} from "node:fs";
import {writeBytecode,abc,ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";
const a=(op,A,B=0,C=0)=>abc(Opcode[op],A,B,C),j=(op,A,D)=>ad(Opcode[op],A,D);
function worker(cached,different){
  const code=[],labels=new Map(),fix=[];
  const put=(...words)=>code.push(...words),mark=(name)=>labels.set(name,code.length);
  const jump=(op,A,label,aux)=>{fix.push([code.length,op,A,label]);put(0);if(aux!==undefined)put(aux);};
  const packet=(second)=>put(a("GETVARARGS",4,3),j(cached?"DUPCLOSURE":"NEWCLOSURE",6,
      cached?(second&&different?4:3):0),j("DUPTABLE",7,2));
  put(a("PREPVARARGS",0),a("LOADNIL",0),j("LOADN",1,3),j("LOADN",2,1),j("LOADN",3,1));
  jump("FORNPREP",1,"done");packet(false);
  mark("body");put(a("GETGLOBAL",8),0,a("MOVE",9,3),a("MOVE",10,4),a("MOVE",11,5),a("MOVE",12,6),a("CALL",12,1,2));
  if(different){
    jump("JUMPIFEQ",0,"same",6);put(a("LOADB",13,0,1));
    mark("same");put(a("LOADB",13,1),a("MOVE",0,6));
  }else put(a("LOADB",13,0));
  put(a("GETTABLEKS",14,7),1,a("SETTABLEKS",3,7),1,a("CALL",8,7,1));
  jump("FORNLOOP",1,"second");jump("JUMP",0,"done");
  mark("second");packet(true);jump("JUMP",0,"body");
  mark("done");put(a("RETURN",0,1));
  for(const [pc,op,A,label] of fix)code[pc]=j(op,A,labels.get(label)-pc-1);
  const leaf=(n)=>({maxStackSize:1,numParams:0,numUpvalues:0,instructions:[j("LOADN",0,n),a("RETURN",0,2)]});
  return {maxStackSize:15,numParams:0,numUpvalues:0,isVararg:true,children:[leaf(12),leaf(22)],constants:[
    {kind:"string",value:"print"},{kind:"string",value:"tag"},{kind:"table",keys:[1]},
    {kind:"closure",protoId:0},{kind:"closure",protoId:1},
  ],instructions:code};
}
const root=(cached,different)=>({maxStackSize:3,numParams:0,numUpvalues:0,children:[worker(cached,different)],instructions:[
  j("NEWCLOSURE",0,0),j("LOADN",1,7),a("LOADNIL",2),a("CALL",0,3,1),a("RETURN",0,1),
]});
for(const [id,cached,different] of [["fresh-vararg-template",false,false],["cached-vararg-template",true,false],["different-vararg-template",true,true]]){
  writeFileSync(new URL(id+".luauc",import.meta.url),writeBytecode(root(cached,different),{version:6,typesVersion:1}));
}
