import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedMoveCycleEntry} from "../src/decode/ShareCopiedMoveCycleEntry.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

const cycle = (differentArm = false) => proto({numParams:7,maxStackSize:9,instructions:[
  ad(Opcode.JUMPIFNOTLE,0,14),1, // pc 0: outside pretest
  abc(Opcode.MOVE,4,2),abc(Opcode.MOVE,5,0),ad(Opcode.JUMP,0,6),
  ad(Opcode.JUMPIF,6,3), // pc 5: inner header
  abc(Opcode.MOVE,4,2),abc(Opcode.MOVE,5,0),ad(Opcode.JUMP,0,2),
  abc(Opcode.MOVE,4,2),abc(Opcode.MOVE,5,differentArm ? 3 : 0),
  abc(Opcode.CALL,4,2,1), // pc 11: shared body
  abc(Opcode.ADD,0,0,3),ad(Opcode.JUMPIFLE,0,-9),1,
  abc(Opcode.RETURN,0,2),
]});

it("folds the copied entry and preserves loop effects and empty entry",()=>{
  const body=cycle(), raw=decode(body).module.prototypes[0]!;
  const rewritten=shareCopiedMoveCycleEntry(raw);
  const edge=rewritten.instructions.find(i=>i.pc===2);
  expect(edge?.opcode).toBe(Opcode.JUMP);
  expect(edge?.jumpTarget).toBe(5);
  expect(rewritten.instructions.filter(i=>i.opcode===Opcode.CALL)).toHaveLength(1);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const source=sourceOf(proto({children:[body],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
  const dir=mkdtempSync(join(tmpdir(),"luvex-copy-cycle-"));
  try{
    const file=join(dir,"cycle.luau");
    writeFileSync(file,`local run=(function()
${source}
end)()
local calls={}
local function observe(x) calls[#calls+1]=x end
print(run(1,3,observe,1,nil,nil,true))
print(run(2,3,observe,1,nil,nil,false))
print(run(4,3,observe,1,nil,nil,true))
print(#calls, calls[1], calls[2], calls[3], calls[4], calls[5])
`);
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("4\n4\n4\n5\t1\t2\t3\t2\t3\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("does not redirect when one arm delivers a different call argument",()=>{
  const raw=decode(cycle(true)).module.prototypes[0]!;
  expect(shareCopiedMoveCycleEntry(raw)).toBe(raw);
});
