import {expect,it} from "vitest";
import {shareMirroredScalarLiteral} from "../src/decode/MirroredScalarLiteral.js";
import {writeBytecode} from "../src/decode/BytecodeWriter.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {abc,ad,Opcode as n,proto,strings} from "./helpers.ts";
const literal=(variant:string)=>proto({numParams:1,maxStackSize:8,constants:strings("memo","other"),
 instructions:[
 ad(n.JUMPIFNOT,0,6),ad(n.LOADK,6,0),ad(variant==="different test"?n.JUMPIF:n.JUMPIFNOT,0,2),
 abc(n.MOVE,2,6),ad(variant==="poll"?n.JUMPBACK:n.JUMP,0,4),ad(n.LOADK,2,variant==="different scalar"?1:0),
 ad(n.JUMP,0,2),ad(n.JUMPIFNOT,0,-3),ad(n.JUMP,0,-6),
 variant==="live scratch"?abc(n.MOVE,3,6):ad(n.LOADN,6,0),abc(n.RETURN,2,2),
 ]});
const property=(variant:string)=>proto({numParams:4,maxStackSize:9,constants:strings("memo","other"),
 instructions:[
 ad(n.JUMPIFNOT,0,2),abc(n.GETTABLEKS,7,1),0,ad(n.JUMPIFNOT,0,4),
 abc(n.MOVE,4,7),abc(n.MOVE,5,3),ad(n.LOADN,6,2),ad(variant==="poll"?n.JUMPBACK:n.JUMP,0,4),
 abc(n.GETTABLEKS,4,variant==="different object"?0:1),variant==="different key"?1:0,
 abc(n.MOVE,5,3),ad(n.LOADN,6,variant==="different argument"?9:2),abc(n.CALL,2,5,2),
 variant==="live scratch"?abc(n.MOVE,8,7):ad(n.LOADN,7,0),abc(n.RETURN,2,2),
 ]});
const decoded=(f:ReturnType<typeof proto>)=>{
 const {module}=decodeBytecode(writeBytecode(f,{version:14,typesVersion:1}),{opcodeEncoding:"official"});
 return module.prototypes[module.mainProtoId]!;
};
it.each(["match","different test","poll","different scalar","live scratch"])("shares repeated literal guard only when its scratch dies (%s)",variant=>{
 const p=decoded(literal(variant)),q=shareMirroredScalarLiteral(p);
 if(variant!=="match"){expect(q).toBe(p);return;}
 expect(q.instructions[0]).toMatchObject({opcode:n.JUMP,jumpTarget:5});
 expect([...q.code.slice(1)]).toEqual([...p.code.slice(1)]);
});
it.each(["match","different object","different key","different argument","live scratch","poll"])("shares only the same ordered property packet and consumer (%s)",variant=>{
 const p=decoded(property(variant)),q=shareMirroredScalarLiteral(p);
 if(variant!=="match"){expect(q).toBe(p);return;}
 expect(q.instructions[0]).toMatchObject({opcode:n.JUMP,jumpTarget:8});
 expect([...q.code.slice(1)]).toEqual([...p.code.slice(1)]);
});

import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sourceOf} from "./helpers.ts";
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps one indexed read and one consumer call, in that order on both lanes",()=>{
 const body=sourceOf(proto({children:[property("match")],maxStackSize:1,instructions:[
  ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2),
 ]}));
 const dir=mkdtempSync(join(tmpdir(),"luvex-shared-property-"));
 try{
  const path=join(dir,"check.luau");
  writeFileSync(path,`local function factory()\n${body}\nend
local run=factory()
local effects={}
local object=setmetatable({}, {__index=function(_,key)
  table.insert(effects, "get:" .. key)
  return #effects * 10
end})
local function collect(tag,value,again,seed)
  table.insert(effects, "call:" .. tag .. ":" .. again)
  return value + seed
end
print(run(true,object,collect,"a"))
print(run(false,object,collect,"b"))
print(table.concat(effects,","))
`);
  const result=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:5000});
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("12\n32\nget:memo,call:a:a,get:memo,call:b:b");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
