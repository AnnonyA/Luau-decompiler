import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,Opcode,proto,sourceOf,strings} from "./helpers.ts";

const n=Opcode;
const forward=proto({isVararg:true,maxStackSize:3,instructions:[
 abc(n.PREPVARARGS,0),abc(n.GETVARARGS,0,0),abc(n.RETURN,0,0),
]});
const effectfulForward={...forward,constants:strings("observed"),instructions:[
 abc(n.PREPVARARGS,0),ad(n.LOADN,0,1),abc(n.SETGLOBAL,0),0,
 abc(n.GETVARARGS,0,0),abc(n.RETURN,0,0),
]};
const fixedAppend=(variant:"private"|"sparse"|"keyed"|"two keys"|"opposite order"|"unknown callee"|"published table"|"effectful callee"="private")=>proto({
 maxStackSize:9,children:[variant==="effectful callee"?effectfulForward:forward],
 constants:strings("producer","observe","label","label2"),
 numParams:variant==="opposite order"?1:0,instructions:[
 ad(n.NEWCLOSURE,1,0),abc(n.NEWTABLE,2,variant==="keyed"?1:variant==="two keys"||variant==="opposite order"?2:0),2,
 ad(n.LOADN,3,11),abc(n.SETLIST,2,3,2),1,
 ...(variant==="keyed"||variant==="two keys"?[
  ad(n.LOADN,7,55),abc(n.SETTABLEKS,7,2),2,
  ...(variant==="two keys"?[ad(n.LOADN,7,66),abc(n.SETTABLEKS,7,2),3]:[]),
 ]:[]),
 ...(variant==="opposite order"?[
  ad(n.LOADN,7,55),ad(n.JUMPIF,0,5),
  abc(n.SETTABLEKS,7,2),2,abc(n.SETTABLEKS,7,2),3,ad(n.JUMP,0,4),
  abc(n.SETTABLEKS,7,2),3,abc(n.SETTABLEKS,7,2),2,
 ]:[]),
 abc(n.GETTABLEN,0,2,0), // observe the preexisting table before its open append
 ...(variant==="published table"?[abc(n.GETGLOBAL,7),1,abc(n.MOVE,8,2),abc(n.CALL,7,2,1)]:[]),
 ...(variant==="unknown callee"?[abc(n.GETGLOBAL,3),0]:[abc(n.MOVE,3,1)]),
 ...(variant==="sparse"?[abc(n.LOADNIL,4),ad(n.LOADN,5,33),abc(n.CALL,3,3,0)]
  :[ad(n.LOADN,4,22),abc(n.LOADNIL,5),ad(n.LOADN,6,44),abc(n.CALL,3,4,0)]),
 abc(n.SETLIST,2,3,0),2,
 abc(n.MOVE,3,0),abc(n.RETURN,2,3),
]});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU).each(["private","sparse","keyed","two keys"] as const)(
 "keeps the old prefix, exact nil slots and native length after an open append (%s)",(variant)=>{
 const reconstructed=sourceOf(fixedAppend(variant));
 const dir=mkdtempSync(join(tmpdir(),"luvex-open-list-"));
 try{
  const file=join(dir,"inspect.luau");
  writeFileSync(file,`local function run()\n${reconstructed}\nend\nlocal t, before=run()\nprint(before,t[1],t[2],t[3],t[4],#t,t.label,t.label2)\n`);
  const run=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000});
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout.trim()).toBe(variant==="sparse"?"11\t11\tnil\t33\tnil\t3\tnil\tnil":
    "11\t11\t22\tnil\t44\t4\t"+(variant==="keyed"||variant==="two keys"?"55":"nil")+
    "\t"+(variant==="two keys"?"66":"nil"));
 }finally{rmSync(dir,{recursive:true,force:true});}
});


it.each(["unknown callee","published table","effectful callee","opposite order"] as const)(
  "does not rebuild a complete private constructor without proof (%s)", variant=>{
    expect(sourceOf(fixedAppend(variant))).not.toMatch(/= \{\s*[a-zA-Z_][a-zA-Z_0-9]*\[1\],/);
  },
);
