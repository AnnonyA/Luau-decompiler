import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedCycleEntryLookup,shareCopiedShortCircuitEntry} from "../src/decode/NormalizeControlFlow.js";
import {abc,ad,decode,Opcode,proto,sourceOf,strings} from "./helpers.ts";

it.each(["same","observed temporary","different second operand","different second falsity"] as const)(
  "coalesces both ordered tests only with the same destinations and dead scratch (%s)", variant=>{
    const fixture=proto({numParams:3,maxStackSize:8,instructions:[
      ad(Opcode.LOADN,7,0),
      ad(Opcode.JUMPIF,0,8),                     // 1 -> 10
      ad(Opcode.LOADN,5,0),
      ad(Opcode.JUMPIFLT,5,12),1,                // 3 -> 16
      ad(Opcode.LOADN,6,0),abc(Opcode.MOVE,5,6),
      ad(Opcode.JUMPIFNOTLT,5,variant==="different second falsity"?14:13),
      variant==="different second operand"?1:2, // 7 -> 21
      ad(Opcode.JUMP,0,6),                       // 9 -> 16
      ad(Opcode.LOADN,5,0),
      ad(Opcode.JUMPIFLT,5,4),1,                 // 11 -> 16
      ad(Opcode.LOADN,5,0),
      ad(Opcode.JUMPIFNOTLT,5,6),2,              // 14 -> 21
      variant==="observed temporary"?abc(Opcode.MOVE,7,6):ad(Opcode.LOADN,7,1),
      ad(Opcode.LOADN,1,-1),ad(Opcode.LOADN,2,-1),
      ad(Opcode.JUMPBACK,0,-10),                 // 19 -> 10
      abc(Opcode.RETURN,7,2),                    // dead
      abc(Opcode.RETURN,7,2),
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopiedShortCircuitEntry(before);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const factory=proto({children:[fixture],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
    const dir=mkdtempSync(join(tmpdir(),"luvex-ordered-packet-"));
    try{
      const file=join(dir,"test.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(sourceOf(factory))}))()
for _, flag in ipairs({false,true}) do print(run(flag,3,-1),run(flag,-1,3),run(flag,0,0)) end
`);
      expect(execFileSync(vm,["-O1",file],{encoding:"utf8",timeout:5000}).trim()).toBe("1\t1\t0\n1\t1\t0");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

it.each(["same","different scratch","different field"] as const)(
  "shares a refresh packet without repeating the record lookup (%s)", variant=>{
    const before=decode(proto({numParams:4,maxStackSize:9,constants:strings("entry","other"),instructions:[
      ad(Opcode.JUMPIFNOT,0,5),                     // 0 -> 6
      abc(Opcode.GETTABLE,4,1,3),
      abc(Opcode.GETTABLEKS,5,4),variant==="different field"?1:0,
      abc(Opcode.MOVE,6,variant==="different scratch"?1:2),
      ad(Opcode.JUMP,0,4),                           // 5 -> 10
      abc(Opcode.GETTABLE,4,1,3),
      abc(Opcode.GETTABLEKS,5,4),0,
      abc(Opcode.MOVE,6,2),
      ad(Opcode.JUMPIFNOT,5,2),                      // 10 -> 13
      abc(Opcode.MOVE,3,6),ad(Opcode.JUMPBACK,0,-7),
      abc(Opcode.RETURN,6,2),
    ]})).module.prototypes[0]!;
    const after=shareCopiedCycleEntryLookup(before);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===1)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:6});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([1]);
  });
