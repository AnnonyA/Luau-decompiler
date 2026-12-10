import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { abc, ad, Opcode as n, proto, sourceOf, strings } from "./helpers.ts";

const packet=(variant:"private"|"escaped"|"live alias")=>proto({
  numParams:2,maxStackSize:23,constants:strings("pack","observe"),
  instructions:[
    abc(n.NEWTABLE,2,0),113,
    ...Array.from({length:7},(_,batch)=>[
      ...Array.from({length:16},(_,slot)=>ad(n.LOADN,3+slot,batch*16+slot+1)),
      abc(n.SETLIST,2,3,17),batch*16+1,
      ...(batch===0?[abc(n.GETTABLEN,1,2,0)]:[]),
      ...(batch!==2?[]:[
        abc(n.MOVE,20,2),ad(n.JUMPIFNOT,20,1),ad(n.LOADN,21,99),
        ...(variant==="escaped"?[abc(n.GETGLOBAL,5),1,abc(n.MOVE,6,20),abc(n.CALL,5,2,1)]:[]),
        ...(variant==="live alias"?[]:[ad(n.LOADN,20,0)]),
      ]),
    ]).flat(),
    abc(n.NAMECALL,3,0),0,abc(n.CALL,3,2,0),abc(n.SETLIST,2,3,0),113,
    abc(n.MOVE,3,1),
    abc(n.MOVE,4,20),abc(n.RETURN,2,4),
  ],
});
const asFunction=(variant:Parameters<typeof packet>[0])=>sourceOf(proto({
 children:[packet(variant)],maxStackSize:1,instructions:[ad(n.NEWCLOSURE,0,0),abc(n.RETURN,0,2)]
}));

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("rebuilds all prior batches after a killed truth scratch with an open tail",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-method-batches-"));
  try{
    const file=join(dir,"inspect.luau");
    writeFileSync(file,`local function loadPacket()\n${asFunction("private")}\nend
local run = loadPacket()
local receiver={}
function receiver:pack() return 113,nil,115 end
local t,before,scratch=run(receiver,nil)
print(before,t[1],t[50],t[112],t[113],t[114],t[115],#t,scratch)
`);
    const r=spawnSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000});
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("1\t1\t50\t112\t113\tnil\t115\t115\t0");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it.each(["escaped","live alias"] as const)("does not replace a table with an escaping or surviving identity (%s)",variant=>{
  expect(asFunction(variant)).not.toMatch(/= \{\s*([a-zA-Z_]\w*)\[1\],\s*\1\[2\],/);
});
