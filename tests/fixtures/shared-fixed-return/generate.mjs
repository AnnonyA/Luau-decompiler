import {readFileSync, writeFileSync} from "node:fs";
import {writeBytecode, abc, ad} from "../../../dist/decode/BytecodeWriter.js";
import {Opcode} from "../../../dist/decode/Opcode.js";

// The worker's exact instructions are extracted from official Hard Full
// mut1-509/O1g0+x2; remove unrelated prototypes and supply a standalone caller.
const worker = JSON.parse(readFileSync(new URL("worker.json", import.meta.url), "utf8"));
const a = (op, A, B = 0, C = 0) => abc(Opcode[op], A, B, C);
const j = (op,A,D) => ad(Opcode[op],A,D);
const strings = (...values) => values.map(value=>({kind:"string",value}));
const isA = answer => ({
  maxStackSize: 4, numParams: 2, numUpvalues: 0, constants: strings("print","IsA"),
  instructions:[a("GETGLOBAL",2),0,j("LOADK",3,1),a("CALL",2,2,1),(answer===null ? a("LOADNIL",2) : a("LOADB",2,answer)),a("RETURN",2,2)],
});
const getKeys = {
  maxStackSize: 2, numParams: 0, numUpvalues: 0, constants: strings("print","GetKeys"),
  instructions:[a("GETGLOBAL",0),0,j("LOADK",1,1),a("CALL",0,2,1),
    a("NEWTABLE",0),1,j("LOADN",1,1),a("SETLIST",0,1,2),1,a("RETURN",0,2)],
};
const root = {
  maxStackSize: 6, numParams: 0, numUpvalues: 0, constants: strings("print","Y","Z","IsA","GetKeys"),
  children: [worker,isA(1),isA(0),getKeys,isA(null)],
  instructions:[
    j("NEWCLOSURE",0,0),
    ...[[0,0],[2,1],[2,2],[2,4],[1,1]].flatMap(([axis, method])=>[
      a("GETGLOBAL",1),0,a("MOVE",2,0),a("NEWTABLE",3,1),0,
      ...(axis ? [a("NEWTABLE",4,2),0,j("NEWCLOSURE",5,method),a("SETTABLEKS",5,4),3,
        j("NEWCLOSURE",5,3),a("SETTABLEKS",5,4),4,a("SETTABLEKS",4,3),axis] : []),
      a("CALL",2,2,2),a("LOADNIL",3),a("CALL",1,3,1),
    ]),
    a("RETURN",0,1),
  ],
};
writeFileSync(new URL("shared-fixed-return.luauc", import.meta.url), writeBytecode(root, {version: 6, typesVersion: 1}));
