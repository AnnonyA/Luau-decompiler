import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedNumericLookupEntry} from "../src/decode/ShareCopiedNumericLookupEntry.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["identical","other index","other destination","extra read","live scratch"] as const)(
  "shares an effectful indexed packet only with equivalent inputs and dead scratch (%s)",variant=>{
    const words:number[]=[],labels=new Map<string,number>(),jumps:Array<[number,Opcode,number,string]>=[];
    const mark=(label:string)=>labels.set(label,words.length);
    const jump=(op:Opcode,a:number,target:string)=>{
      jumps.push([words.length,op,a,target]);words.push(0);
    };
    words.push(ad(Opcode.LOADN,4,2),ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,5,1));
    jump(Opcode.FORNPREP,4,"after");
    mark("gate");jump(Opcode.JUMPIFNOT,0,"simple");
    words.push(abc(Opcode.GETTABLE,7,1,variant==="other index"?5:6),abc(Opcode.MOVE,10,3));
    jump(Opcode.JUMPIFNOT,10,"plain");
    if(variant==="extra read")words.push(abc(Opcode.GETTABLE,11,1,6));
    else words.push(abc(Opcode.MOVE,11,2));
    words.push(abc(Opcode.MOVE,8,variant==="other destination"?1:11));
    jump(Opcode.JUMP,0,"body");
    mark("plain");words.push(abc(Opcode.MOVE,8,2));jump(Opcode.JUMP,0,"body");
    mark("simple");words.push(abc(Opcode.GETTABLE,7,1,6),abc(Opcode.MOVE,8,2));
    jump(Opcode.JUMP,0,"body");
    mark("body");
    words.push(abc(Opcode.MOVE,10,3));
    jump(Opcode.JUMPIFNOT,10,"check");
    words.push(abc(Opcode.MOVE,11,7));
    mark("check");jump(Opcode.JUMPIFNOT,10,"store");
    words.push(abc(Opcode.MOVE,9,11));
    mark("store");words.push(abc(Opcode.SETTABLE,variant==="live scratch"?11:7,8,6));
    jump(Opcode.FORNLOOP,4,"hot");
    jump(Opcode.JUMP,0,"after");
    mark("hot");words.push(abc(Opcode.GETTABLE,7,1,6),abc(Opcode.MOVE,8,2));jump(Opcode.JUMP,0,"body");
    mark("after");words.push(abc(Opcode.RETURN,2,2));
    for(const [pc,op,r,target] of jumps)words[pc]=ad(op,r,labels.get(target)!-pc-1);
    const body=proto({numParams:4,maxStackSize:12,instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareCopiedNumericLookupEntry(before);
    if(variant!=="identical"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("gate")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([labels.get("gate")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-copied-numeric-lookup-"));
    try{
      const file=join(dir,"lookup.luau");
      writeFileSync(file,`local run=(function()
${src}
end)()
for _,entry in {false,true} do
    local input=setmetatable({}, {__index=function(_,key)
        print("read",key)
        return key+10
    end})
    local result=run(entry,input,{},entry)
    print(result[1],result[2])
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("read\t1\nread\t2\n11\t12\n".repeat(2));
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);

it.each(["identical","different index","live scratch"] as const)(
  "shares the first numeric refresh without skipping a live prefix (%s)", variant=>{
    const body=proto({numParams:3,maxStackSize:10,instructions:[
      ad(Opcode.LOADN,3,2),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),
      ad(Opcode.FORNPREP,3,8),                         // 3 -> 12
      abc(Opcode.MOVE,8,0),                            // dead unless body reads it
      abc(Opcode.GETTABLE,7,1,5),
      abc(Opcode.SETTABLE,variant==="live scratch"?8:7,2,5),
      ad(Opcode.FORNLOOP,3,2),                         // 7 -> 10
      ad(Opcode.JUMP,0,3),                             // 8 -> 12
      abc(Opcode.RETURN,2,2),                          // disconnected boundary
      abc(Opcode.GETTABLE,7,1,variant==="different index"?4:5),
      ad(Opcode.JUMP,0,-6),                            // 11 -> 6
      abc(Opcode.RETURN,2,2),
    ]});
    const before=decode(body).module.prototypes[0]!;
    const after=shareCopiedNumericLookupEntry(before,true);
    if(variant!=="identical"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
    expect(after.instructions.find(i=>i.pc===5)?.opcode).toBe(Opcode.NOP);
    expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([4,5]);

    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const src=sourceOf(proto({children:[body],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-direct-numeric-lookup-"));
    try {
      const file=join(dir,"lookup.luau");
      writeFileSync(file,`local run=(function()
${src}
end)()
local input=setmetatable({}, {__index=function(_,k) print("read",k); return 10+k end})
local actual=run("not stored",input,{})
print(actual[1],actual[2])
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("read\t1\nread\t2\n11\t12\n");
    } finally {rmSync(dir,{recursive:true,force:true});}
  },
);
