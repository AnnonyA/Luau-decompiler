import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopyOfLoopRefresh} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["same refresh","different lookup","different move"] as const)(
  "shares a native backedge refresh without moving its state write (%s)", variant => {
    const body = proto({numParams:3,maxStackSize:5,constants:[
      {kind:"string",value:"position"},{kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),                   // outer reload
      abc(Opcode.MOVE,4,2),
      ad(Opcode.JUMPXEQKNIL,3,11),0,                // exit at 14
      abc(Opcode.ADDK,2,2,1),
      ad(Opcode.JUMPIF,3,3),                        // truthy arm -> 9
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMPBACK,0,-9),                     // 8 -> 0
      abc(Opcode.SETTABLEKS,2,0),0,
      abc(Opcode.GETTABLE,3,1,variant==="different lookup"?4:2),
      abc(Opcode.MOVE,4,variant==="different move"?3:2),
      ad(Opcode.JUMP,0,-12),                        // 13 -> 2
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(body).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same refresh"){
      expect(after).toBe(before);
      return;
    }
    expect(before.instructions.find(i=>i.pc===8)?.jumpTarget).toBe(0);
    expect(after.instructions.find(i=>i.pc===8)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:11});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([8]);
  },
);

it.each(["same fields","different member","different fetch"] as const)(
  "shares only the field suffix after an already completed record lookup (%s)", variant=>{
    const before=decode(proto({numParams:4,maxStackSize:7,constants:[
      {kind:"string",value:"flag"},{kind:"string",value:"tag"},{kind:"string",value:"other"},
    ],instructions:[
      abc(Opcode.GETTABLE,4,0,3),                                      // 0
      abc(Opcode.GETTABLEKS,5,4),0,                                    // 1 entry fields
      abc(Opcode.GETTABLEKS,6,4),1,                                    // 3
      ad(Opcode.JUMPIFNOT,5,8),                                        // 5 -> 14
      ad(Opcode.JUMPIFNOT,1,8),                                        // 6 -> 15
      ad(Opcode.JUMPBACK,0,0),                                         // 7 -> 8
      abc(Opcode.GETTABLE,4,0,3),                                      // 8 inner fetch
      abc(Opcode.GETTABLEKS,5,4),0,                                    // 9 identical suffix
      abc(Opcode.GETTABLEKS,6,4),variant==="different member"?2:1,     // 11
      ad(Opcode.JUMP,0,-9),                                            // 13 -> 5
      abc(Opcode.RETURN,6,2),                                          // 14
      abc(Opcode.GETTABLE,4,0,variant==="different fetch"?2:3),         // 15 already done
      ad(Opcode.JUMP,0,-16),                                           // 16 -> 1
    ]})).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same fields"){expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===16)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([16]);
  },
);

it.each(["both members match","different first member","different second member"] as const)(
  "redirects a real poll only when both record members match (%s)", variant=>{
    const fixture=proto({numParams:3,maxStackSize:6,constants:[
      {kind:"string",value:"flag"}, {kind:"string",value:"tag"},
      {kind:"string",value:"position"}, {kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),
      abc(Opcode.GETTABLEKS,4,3),0,
      abc(Opcode.GETTABLEKS,5,3),1,
      ad(Opcode.JUMPIFNOT,4,14),abc(Opcode.NOP),                  // 5 -> 20
      abc(Opcode.ADDK,2,2,3),
      ad(Opcode.JUMPIF,5,3),                                    // 8 -> 12
      abc(Opcode.SETTABLEKS,2,0),2,
      ad(Opcode.JUMPBACK,0,-12),                                 // 11 -> 0
      abc(Opcode.SETTABLEKS,2,0),2,
      abc(Opcode.GETTABLE,3,1,2),
      abc(Opcode.GETTABLEKS,4,3),variant==="different first member"?1:0,
      abc(Opcode.GETTABLEKS,5,3),variant==="different second member"?0:1,
      ad(Opcode.JUMP,0,-15),                                    // 19 -> 5
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="both members match"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===11)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:14});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([11]);
  });

it.each(["same index","different index"] as const)(
  "retains the poll while redirecting a copied single record lookup (%s)", variant=>{
    const fixture=proto({numParams:3,maxStackSize:5,constants:[
      {kind:"string",value:"position"},{kind:"number",value:1},
    ],instructions:[
      abc(Opcode.GETTABLE,3,1,2),
      ad(Opcode.JUMPXEQKNIL,3,10),0,                         // 1 -> 12
      abc(Opcode.ADDK,2,2,1),
      ad(Opcode.JUMPIF,3,3),                                // 4 -> 8
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMPBACK,0,-8),                             // 7 -> 0
      abc(Opcode.SETTABLEKS,2,0),0,
      abc(Opcode.GETTABLE,3,1,variant==="different index"?4:2),
      ad(Opcode.JUMP,0,-11),                                // 11 -> 1
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same index"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===7)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:10});
  },
);

it.each(["same shared refresh","different incoming write","different lookup"] as const)(
  "redirects a poll after the same state write on multiple predecessors (%s)", variant=>{
    const fixture=proto({numParams:4,maxStackSize:6,constants:[
      {kind:"string",value:"position"},{kind:"number",value:1},{kind:"string",value:"other"},
    ],instructions:[
      abc(Opcode.GETTABLE,4,1,2),
      ad(Opcode.JUMPXEQKNIL,4,15),0,                   // 1 -> 17
      abc(Opcode.ADDK,2,2,1),
      ad(Opcode.JUMPIF,4,4),                         // 4 -> 9
      ad(Opcode.JUMPIF,3,6),                         // 5 -> 12
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMPBACK,0,-9),                      // 8 -> 0
      abc(Opcode.SETTABLEKS,2,0),0,
      ad(Opcode.JUMP,0,3),                           // 11 -> 15
      abc(Opcode.SETTABLEKS,2,0),variant==="different incoming write"?2:0,
      ad(Opcode.JUMP,0,0),                           // 14 -> 15
      abc(Opcode.GETTABLE,4,1,variant==="different lookup"?3:2),
      ad(Opcode.JUMP,0,-16),                         // 16 -> 1
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(fixture).module.prototypes[0]!;
    const after=shareCopyOfLoopRefresh(before);
    if(variant!=="same shared refresh"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===8)).toMatchObject({opcode:Opcode.JUMPBACK,jumpTarget:15});
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([8]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[fixture],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-shared-ip-refresh-"));
    try{
      const path=join(dir,"dispatcher.luau");
      writeFileSync(path,`local run=assert(loadstring(${JSON.stringify(src)}))()
for _, flag in ipairs({false,true}) do
  local current=1
  local state=setmetatable({}, {__newindex=function(_,key,value) print(key,value);current=value end})
  local entries=setmetatable({}, {__index=function(_,index)
    print("read",index,current)
    if index<3 then return index==1 end
  end})
  print(run(state,entries,1,flag))
end
`);
      expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
        "read\t1\t1\nposition\t2\nread\t2\t2\nposition\t3\nread\t3\t3\n3\n".repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["same member", "different member"] as const)(
  "shares a record refresh with one exact member read and preserves effect order (%s)", variant => {
    const fixture = proto({numParams: 4, maxStackSize: 6, constants: [
      {kind: "string", value: "active"}, {kind: "string", value: "other"},
      {kind: "string", value: "position"}, {kind: "number", value: 1},
    ], instructions: [
      abc(Opcode.GETTABLE, 4, 1, 2),                     // 0
      abc(Opcode.GETTABLEKS, 5, 4), 0,                   // 1
      ad(Opcode.JUMPIFNOT, 5, 12),                       // 3 -> 16
      abc(Opcode.ADDK, 2, 2, 3),                        // 4
      ad(Opcode.JUMPIFNOT, 3, 3),                        // 5 -> 9
      abc(Opcode.SETTABLEKS, 2, 0), 2,                   // 6
      ad(Opcode.JUMPBACK, 0, -9),                        // 8 -> 0
      abc(Opcode.SETTABLEKS, 2, 0), 2,                   // 9
      abc(Opcode.GETTABLE, 4, 1, 2),                     // 11
      abc(Opcode.GETTABLEKS, 5, 4), variant === "different member" ? 1 : 0,
      ad(Opcode.JUMP, 0, -12),                           // 14 -> 3
      abc(Opcode.NOP),
      abc(Opcode.RETURN, 2, 2),
    ]});
    const before = decode(fixture).module.prototypes[0]!;
    const after = shareCopyOfLoopRefresh(before);
    if (variant === "different member") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 8))
      .toMatchObject({opcode: Opcode.JUMPBACK, jumpTarget: 11});
    expect([...before.code].flatMap((word, pc) => word === after.code[pc] ? [] : [pc]))
      .toEqual([8]);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const src = sourceOf(proto({children: [fixture], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-single-field-refresh-"));
    try {
      const path = join(dir, "refresh.luau");
      writeFileSync(path, `local run=assert(loadstring(${JSON.stringify(src)}))()
for _, poll in ipairs({false, true}) do
  local position = 1
  local state = setmetatable({}, {__newindex = function(_, k, value)
    print(k, value); position = value
  end})
  local entries = setmetatable({}, {__index = function(_, index)
    print("read", index, position)
    return setmetatable({}, {__index = function(_, key) print(key, index); return index < 3 end})
  end})
  print(run(state, entries, 1, poll))
end
`);
      expect(execFileSync(vm, [path], {encoding: "utf8", timeout: 5000})).toBe(
        "read\t1\t1\nactive\t1\nposition\t2\nread\t2\t2\nactive\t2\nposition\t3\nread\t3\t3\nactive\t3\n3\n".repeat(2),
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

it.each(["matching move", "different move", "different store"] as const)(
  "shares a refresh with a copied scalar only after exact incoming state writes (%s)", variant => {
    const fixture = proto({numParams: 4, maxStackSize: 6, constants: [
      {kind: "string", value: "position"}, {kind: "number", value: 1},
      {kind: "string", value: "other"},
    ], instructions: [
      abc(Opcode.GETTABLE, 4, 1, 2),                          // 0
      abc(Opcode.MOVE, 5, 2),                                 // 1
      ad(Opcode.JUMPXEQKNIL, 4, 16), 0,                       // 2 -> 19
      abc(Opcode.ADDK, 2, 2, 1),                              // 4
      ad(Opcode.JUMPIF, 4, 4),                                // 5 -> 10
      ad(Opcode.JUMPIF, 3, 6),                                // 6 -> 13
      abc(Opcode.SETTABLEKS, 2, 0), 0,                         // 7
      ad(Opcode.JUMPBACK, 0, -10),                            // 9 -> 0
      abc(Opcode.SETTABLEKS, 2, 0), 0,                         // 10
      ad(Opcode.JUMP, 0, 3),                                  // 12 -> 16
      abc(Opcode.SETTABLEKS, 2, 0), variant === "different store" ? 2 : 0,
      ad(Opcode.JUMP, 0, 0),                                  // 15 -> 16
      abc(Opcode.GETTABLE, 4, 1, 2),                          // 16
      abc(Opcode.MOVE, 5, variant === "different move" ? 3 : 2),
      ad(Opcode.JUMP, 0, -17),                                // 18 -> 2
      abc(Opcode.RETURN, 5, 2),
    ]});
    const before = decode(fixture).module.prototypes[0]!;
    const after = shareCopyOfLoopRefresh(before);
    if (variant !== "matching move") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === 9))
      .toMatchObject({opcode: Opcode.JUMPBACK, jumpTarget: 16});
    expect([...before.code].flatMap((word, pc) => word === after.code[pc] ? [] : [pc]))
      .toEqual([9]);
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const src = sourceOf(proto({children: [fixture], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-refresh-copied-register-"));
    try {
      const file = join(dir, "refresh.luau");
      writeFileSync(file, `local run=assert(loadstring(${JSON.stringify(src)}))()
for _, flag in ipairs({false, true}) do
  local position = 1
  local state = setmetatable({}, {__newindex = function(_, k, v) print(k,v); position = v end})
  local entries = setmetatable({}, {__index = function(_, idx)
    print("read",idx,position)
    if idx < 3 then return idx == 1 end
  end})
  print(run(state, entries, 1, flag))
end
`);
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(
        "read\t1\t1\nposition\t2\nread\t2\t2\nposition\t3\nread\t3\t3\n3\n".repeat(2),
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);
