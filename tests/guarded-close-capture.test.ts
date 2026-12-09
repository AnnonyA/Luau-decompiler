import {expect,it} from "vitest";
import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {abc,ad,Opcode as n,proto,sourceOf} from "./helpers.ts";
const getter=proto({numUpvalues:1,maxStackSize:2,constants:[{kind:"number",value:1}],
 instructions:[abc(n.GETUPVAL,0,0),abc(n.ADDK,0,0,0),abc(n.RETURN,0,2)]});
const wrapper=proto({numParams:2,maxStackSize:9,children:[getter],constants:[{kind:"number",value:2}],
 instructions:[
  ad(n.LOADN,2,10),ad(n.LOADN,3,6),ad(n.NEWCLOSURE,4,0),abc(n.CAPTURE,1,3),
  ad(n.JUMPIFNOT,0,4), // 4 -> 9
  abc(n.ADDK,7,2,0),abc(n.MOVE,2,7),abc(n.CLOSEUPVALS,3),ad(n.JUMP,0,2),
  abc(n.ADDK,2,2,0),abc(n.CLOSEUPVALS,3),
  abc(n.MOVE,3,1),abc(n.MOVE,5,4),abc(n.CALL,5,1,2),abc(n.MOVE,4,5),
  abc(n.CALL,3,2,2),abc(n.MOVE,4,2),abc(n.RETURN,3,3),
 ]});
it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("closes the same reference cell on both value arms before reusing its register",()=>{
 const script=sourceOf(proto({maxStackSize:1,children:[wrapper],instructions:[ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2)]}));
 const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-close-"));
 try{
  const file=join(dir,"check.luau");
  writeFileSync(file,`local function factory()\n${script}\nend
local run=factory()
local function consume(x) return x + 10 end
print(run(true,consume))
print(run(false,consume))
`);
  const r=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000});
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.stdout.trim()).toBe("17\t12\n17\t12");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
