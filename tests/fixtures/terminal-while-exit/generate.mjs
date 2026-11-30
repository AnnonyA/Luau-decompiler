import {writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

const a = (op,A,B=0,C=0) => abc(Opcode[op],A,B,C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const strings = (...values) => values.map(value=>({kind:"string",value}));
const code = [], labels = new Map(), fixups = [];
const put = (...words) => code.push(...words);
const label = name => labels.set(name, code.length);
const jump = (op,A,target,aux) => {
  fixups.push([code.length,op,A,target]);
  put(0);
  if (aux !== undefined) put(aux);
};

put(j("LOADN",1,0));
label("outer");
put(a("ADDK",1,1,0),j("LOADN",2,0));
label("inner");
put(a("ADDK",2,2,0),a("GETGLOBAL",3),1,a("MOVE",4,2),a("CALL",3,2,1));
jump("JUMPIFNOT",0,"count");
put(a("LOADB",3,1),a("LOADNIL",4),a("RETURN",3,3));
label("count");
put(j("LOADN",3,3));
jump("JUMPIFLE",3,"test",2);
jump("JUMPBACK",0,"inner");
label("test");
put(a("GETGLOBAL",3),1,j("LOADK",4,2),a("CALL",3,2,1),j("LOADN",3,2));
jump("JUMPIFLE",3,"finish",1);
jump("JUMPBACK",0,"outer");
label("finish");
put(a("LOADB",3,0),a("LOADNIL",4),a("RETURN",3,3));
for (const [at,op,A,target] of fixups) code[at]=j(op,A,labels.get(target)-at-1);
const worker = {
  maxStackSize: 5, numParams: 1, numUpvalues: 0, constants: [{kind:"number",value:1},...strings("print","tail")],
  instructions: code,
};
const root = {
  maxStackSize: 4, numParams: 0, numUpvalues: 0, children: [worker], constants: strings("print"),
  instructions: [
    j("NEWCLOSURE",0,0),
    ...[1,0].flatMap(flag=>[a("GETGLOBAL",1),0,a("MOVE",2,0),a("LOADB",3,flag),a("CALL",2,2,3),a("CALL",1,3,1)]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("terminal-while-exit.luauc", import.meta.url), writeBytecode(root, {version:6,typesVersion:1}));
