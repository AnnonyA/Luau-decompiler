import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { abc, ad, Opcode as n, proto, sourceOf, strings } from "./helpers.ts";

const packet=(variant:"private"|"published"|"different reserve"|"overlap"="private")=>proto({
  numParams:2,
  maxStackSize:9,
  constants:strings("pack", "observe"),
  instructions:[
    abc(n.NEWTABLE,2,1),variant==="different reserve"?3:2,
    ad(n.LOADN,3,11),abc(n.SETTABLEN,3,2,variant==="overlap"?1:0),
    abc(n.GETTABLEN,1,2,0),
    ...(variant==="published"?[abc(n.GETGLOBAL,5),1,abc(n.MOVE,6,2),abc(n.CALL,5,2,1)]:[]),
    abc(n.NAMECALL,3,0),0,abc(n.CALL,3,2,0),abc(n.SETLIST,2,3,0),2,
    abc(n.MOVE,3,1),abc(n.RETURN,2,3),
  ],
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps earlier slots and an open method result including nil",()=>{
  const text=sourceOf(proto({
    children:[packet()],maxStackSize:1,
    instructions:[ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2)],
  }));
  const dir=mkdtempSync(join(tmpdir(),"luvex-method-pack-"));
  try{
    const file=join(dir,"inspect.luau");
    writeFileSync(file,`local function loadPacket()\n${text}\nend
local run = loadPacket()
local calls = 0
local receiver = {}
function receiver:pack()
  assert(self == receiver)
  calls += 1
  return 22, nil, 44
end
local t, before = run(receiver, nil)
print(before,t[1],t[2],t[3],t[4],#t,calls)
\n`);
    const r=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000});
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("11\t11\t22\tnil\t44\t4\t1");
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(["published","different reserve","overlap"] as const)("abstains when the method can see a prior alias or allocation differs (%s)",variant=>{
  expect(sourceOf(packet(variant))).not.toMatch(/= \{\s*([a-zA-Z_]\w*)\[1\], \[1\] = \1\[1\],/);
});
