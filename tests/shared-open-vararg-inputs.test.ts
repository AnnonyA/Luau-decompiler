import {expect,it} from "vitest";
import {shareOpenVarargInputs} from "../src/decode/SharedOpenVarargInputs.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {writeBytecode} from "../src/decode/BytecodeWriter.js";
import {abc,ad,Opcode as n,proto} from "./helpers.ts";
const packet=(variant:string)=>proto({
 isVararg:true,numParams:2,maxStackSize:7,
 instructions:[
  abc(n.PREPVARARGS,2),abc(n.MOVE,2,1),ad(n.JUMPIFNOT,0,3), // 2->6
  ad(n.LOADN,3,1),abc(n.GETVARARGS,4,variant==="fixed copy"?2:0),
  ad(variant==="poll"?n.JUMPBACK:n.JUMP,0,2), // 5->8
  ad(n.LOADN,3,2),abc(n.GETVARARGS,variant==="different register"?5:4,0),
  abc(n.CALL,2,variant==="fixed input"?3:0,0),abc(n.RETURN,2,0),
 ],
});
it.each(["same open input","fixed copy","different register","fixed input","poll"])("shares only a complete native vararg pack (%s)",variant=>{
 const {module}=decodeBytecode(writeBytecode(packet(variant),{version:14,typesVersion:1}),{opcodeEncoding:"official"});
 const input=module.prototypes[module.mainProtoId]!,output=shareOpenVarargInputs(input);
 if(variant!=="same open input"){expect(output).toBe(input);return;}
 expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:n.JUMP,jumpTarget:7});
 expect([...output.code.slice(5)]).toEqual([...input.code.slice(5)]);
});

import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sourceOf} from "./helpers.ts";

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps zero values distinct from nil and multiple values at either input lane",()=>{
 const body=sourceOf(proto({children:[packet("same open input")],maxStackSize:1,instructions:[
  ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2),
 ]}));
 const dir=mkdtempSync(join(tmpdir(),"luvex-shared-open-"));
 try{
  const path=join(dir,"check.luau");
  writeFileSync(path,`local function factory()\n${body}\nend
local run=factory()
local function observer(tag, ...)
  return tag, select("#", ...), ...
end
print(run(true,observer))
print(run(false,observer,nil))
print(run(true,observer,nil,3))
print(run(false,observer,4,nil,6))
`);
  const result=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:5000});
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("1\t0\n2\t1\tnil\n1\t2\tnil\t3\n2\t3\t4\tnil\t6");
 }finally{rmSync(dir,{recursive:true,force:true});}
});

const nested=(kind:string)=>proto({
 isVararg:true,numParams:3,maxStackSize:9,
 instructions:[
  abc(n.PREPVARARGS,3),ad(n.LOADN,3,7),abc(n.MOVE,4,1),ad(n.JUMPIFNOT,0,5),
  ad(n.LOADN,5,1),abc(n.GETVARARGS,6,0),abc(n.CALL,4,0,0),
  ad(n.JUMP,0,5),abc(n.NOP),
  ad(n.LOADN,5,2),abc(n.GETVARARGS,kind==="different producer"?7:6,0),abc(n.CALL,4,0,kind==="scalar fallback"?2:0),
  ad(kind==="polling adapter"?n.JUMPBACK:n.JUMP,0,0),
  abc(n.CALL,2,kind==="fixed outer"?3:0,0),abc(n.RETURN,2,0),
 ],
});
it.each(["same nested input","different producer","scalar fallback","polling adapter","fixed outer"])(
 "keeps the two argument setups before sharing a complete nested open packet (%s)",kind=>{
  const {module}=decodeBytecode(writeBytecode(nested(kind),{version:14,typesVersion:1}),{opcodeEncoding:"official"});
  const before=module.prototypes[module.mainProtoId]!,after=shareOpenVarargInputs(before);
  if(kind!=="same nested input"){expect(after).toBe(before);return;}
  expect(after.instructions.find(i=>i.pc===5)).toMatchObject({opcode:n.JUMP,jumpTarget:10});
  expect([...after.code.slice(6)]).toEqual([...before.code.slice(6)]);
 });
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps the nested call in order and forwards all results to its consumer",()=>{
 const body=sourceOf(proto({children:[nested("same nested input")],maxStackSize:1,instructions:[
  ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2),
 ]}));
 const dir=mkdtempSync(join(tmpdir(),"luvex-shared-nested-open-"));
 try{
  const path=join(dir,"check.luau");
  writeFileSync(path,`local function factory()\n${body}\nend
local run=factory()
local effects={}
local function emit(branch, ...)
  table.insert(effects, "emit:" .. branch)
  return branch, ...
end
local function collect(tag, ...)
  table.insert(effects, "collect:" .. tag)
  return tag, select("#", ...), ...
end
print(run(true,emit,collect,nil,3))
print(run(false,emit,collect))
print(table.concat(effects,","))
`);
  const result=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:5000});
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("7\t3\t1\tnil\t3\n7\t1\t2\nemit:1,collect:7,emit:2,collect:7");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
