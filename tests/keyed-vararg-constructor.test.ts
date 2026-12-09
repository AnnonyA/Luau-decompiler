import {expect,it} from "vitest";
import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {abc,ad,Opcode as n,proto,sourceOf,strings} from "./helpers.ts";
const packet=(variant:string)=>proto({
 isVararg:true,numParams:1,maxStackSize:8,constants:strings("count","observe"),
 instructions:[
  abc(n.PREPVARARGS,1),abc(n.NEWTABLE,1,1),variant==="different reserve"?3:0,
  abc(n.SETTABLEKS,0,1),0,
  abc(n.GETTABLEKS,0,1),0,
  ...(variant==="escaped"?[abc(n.GETGLOBAL,4),1,abc(n.MOVE,5,1),abc(n.CALL,4,2,1)]:[]),
  abc(n.GETVARARGS,2,0),abc(n.SETLIST,1,2,0),1,
  abc(n.MOVE,2,0),abc(n.RETURN,1,3),
 ],
});
const fn=(variant:string)=>sourceOf(proto({children:[packet(variant)],maxStackSize:1,instructions:[ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2)]}));
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps named fields, holes and trailing nil on the original open vararg list",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-keyed-varargs-"));
 try{
  const path=join(dir,"check.luau");
  writeFileSync(path,`local function factory()\n${fn("private")}\nend
local run=factory()
local a,b=run(8,11,nil,33,nil)
local c,d=run(9)
print(a.count,b,a[1],a[2],a[3],a[4],c.count,d,c[1])
`);
  const r=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:5000});
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.stdout.trim()).toBe("8\t8\t11\tnil\t33\tnil\t9\t9\tnil");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it.each(["escaped","different reserve"])("does not make a replacement constructor in an exposed or differently reserved field-list (%s)",variant=>{
 expect(fn(variant)).not.toMatch(/= \{\s*(?:count|\["count"\])\s*=.*\.\.\.\s*\}/);
});
