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

function scratchRoot(mode) {
  const observed = mode === "observed", open = mode === "open";
  const code = [], labels = new Map(), fix = [];
  const put = (...words) => code.push(...words);
  const mark = name => labels.set(name, code.length);
  const jump = (op, A, label, aux) => {
    fix.push([code.length, op, A, label]); put(0); if (aux !== undefined) put(aux);
  };
  put(j("LOADN", 3, 77), j("LOADN", 2, 6), j("LOADN", 0, 0), j("LOADN", 1, 1));
  jump("JUMP", 0, "body");
  mark("head"); put(j("LOADN", 3, 4)); jump("JUMPIFEQ", 1, "done", 3);
  mark("body");
  if (observed) put(a("GETGLOBAL", 4), 1, a("MOVE", 5, 3), a("CALL", 4, 2, 1));
  put(a("ADDK", 1, 1, 0), a("ADDK", 0, 0, 0));
  jump("JUMPIFLE", 2, "done", 0);
  jump("JUMPBACK", 0, "head");
  mark("done");
  if (open) {
    put(a("GETGLOBAL", 4), 1, a("MOVE", 5, 0), a("LOADNIL", 6), a("CALL", 4, 3, 1));
    put(a("GETGLOBAL", 1), 1, j("NEWCLOSURE", 2, 0), a("CALL", 2, 1), a("CALL", 1, 0, 1));
  } else put(a("GETGLOBAL", 1), 1, a("MOVE", 2, 0), a("LOADNIL", 3), a("CALL", 1, 3, 1));
  put(a("RETURN", 0, 1));
  for (const [pc, op, A, label] of fix) code[pc] = j(op, A, labels.get(label) - pc - 1);
  const children = open ? [{maxStackSize: 4, numParams: 0, numUpvalues: 0, instructions: [
    j("LOADN", 0, 7), a("LOADNIL", 1), j("LOADN", 2, 9), a("LOADNIL", 3), a("RETURN", 0, 5),
  ]}] : [];
  return {maxStackSize: 7, numParams: 0, numUpvalues: 0, children, constants: [
    {kind: "number", value: 1}, {kind: "string", value: "print"},
  ], instructions: code};
}
for (const [id, mode] of [
  ["literal-scratch-while", "private"], ["literal-scratch-observed", "observed"], ["literal-scratch-open", "open"],
]) {
  writeFileSync(new URL(id + ".luauc", import.meta.url),
    writeBytecode(scratchRoot(mode), {version: 6, typesVersion: 1}));
}
