import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {resolveSingleTripWhile,shareScalarLoopEntry} from "../src/decode/NormalizeControlFlow.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["one trip","extra trip","changed guard"] as const)(
  "specializes only an inevitable first-trip exit (%s)", variant=>{
    const fixture=proto({numParams:2,maxStackSize:9,constants:[
      {kind:"number",value:1},{kind:"number",value:7},{kind:"number",value:0}],
      instructions:[
        ad(Opcode.LOADN,2,7),ad(Opcode.LOADN,3,0),
        ad(Opcode.JUMP,0,0),                                   // 2 -> 3
        ad(Opcode.LOADN,4,1),
        ad(Opcode.JUMPIFNOTLT,3,11),4,                           // 4 -> 16
        ad(Opcode.JUMPIFNOT,0,1),                               // 6 -> 8
        abc(Opcode.ADDK,5,2,0),
        ad(Opcode.JUMPIFNOT,variant==="changed guard"?1:0,2),   // 8 -> 11
        abc(Opcode.MOVE,2,5),ad(Opcode.JUMP,0,1),                // 10 -> 12
        abc(Opcode.ADDK,2,2,variant==="extra trip"?2:0),
        ad(Opcode.JUMPXEQKN,2,4),0x80000001,                    // 12 -> 17
        abc(Opcode.ADDK,3,3,0),
        ad(Opcode.JUMPBACK,0,-13),                              // 15 -> 3
        abc(Opcode.RETURN,3,2),
        abc(Opcode.RETURN,2,2),
      ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=resolveSingleTripWhile(before);
    if(variant!=="one trip"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===12)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:17});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const factory=proto({children:[fixture],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
    const dir=mkdtempSync(join(tmpdir(),"luvex-first-trip-"));
    try{
      const file=join(dir,"test.luau");
      writeFileSync(file,`local run=assert(loadstring(${JSON.stringify(sourceOf(factory))}))()
print(run(true,false),run(false,true))
`);
      expect(execFileSync(vm,["-O1",file],{encoding:"utf8",timeout:5000}).trim()).toBe("8\t8");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

it.each(["dead detour scratch","observed scratch","different condition"] as const)(
  "shares two loop entrances only when the detour is inert (%s)", variant => {
    const words = [
      ad(Opcode.LOADN,1,7),
      ad(Opcode.LOADN,2,0),
      ad(Opcode.LOADN,3,0),
      ad(Opcode.JUMPIF,0,8),                                    // 3 -> 12
      ad(Opcode.LOADN,4,1),
      ad(Opcode.JUMPIFNOTLT,2,11),4,                              // 5 -> 17
      abc(Opcode.ADDK,1,1,0),
      ad(Opcode.LOADN,3,1),
      abc(Opcode.MOVE,2,3),
      ad(Opcode.LOADN,4,8),
      ad(Opcode.JUMP,0,0),                                      // 11 -> 12
      ad(Opcode.LOADN,3,variant==="different condition"?9:7),
      ad(Opcode.JUMPIFNOTEQ,1,2),3,                                 // 13 -> 16
      ad(Opcode.JUMP,0,-12),                                     // 15 -> 4
      abc(Opcode.RETURN,3,2),
      abc(Opcode.RETURN,2,2),
    ];
    if(variant==="observed scratch") words[7]=abc(Opcode.ADD,1,1,3);
    const fixture=proto({numParams:1,maxStackSize:5,constants:[{kind:"number",value:1}],instructions:words});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareScalarLoopEntry(before);
    if(variant!=="dead detour scratch"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===3)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:4});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([3]);
  });
