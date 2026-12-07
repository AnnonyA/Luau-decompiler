import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareCopiedNumericPretests} from "../src/decode/ShareCopiedNumericPretests.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["same","other key","other fallback","other comparison","other remainder","other exit"] as const)(
  "shares only physically identical typed first-trip pretests (%s)",variant=>{
    const words:number[]=[],labels=new Map<string,number>(),jumps:Array<[number,Opcode,number,string]>=[];
    const mark=(name:string)=>labels.set(name,words.length);
    const branch=(op:Opcode,a:number,to:string,aux?:number)=>{
      jumps.push([words.length,op,a,to]);words.push(0);if(aux!==undefined)words.push(aux);
    };
    const packet=(hot:boolean)=>{
      const other=hot&&variant==="other fallback";
      words.push(abc(Opcode.GETTABLE,7,1,hot&&variant==="other key"?4:5),
        abc(Opcode.FASTCALL1,40,7,3),abc(Opcode.MOVE,9,7),
        ad(Opcode.GETIMPORT,8,other?3:2),other?0x40100000:0x40000000,
        abc(Opcode.CALL,8,2,2));
      branch(Opcode.JUMPXEQKS,8,"concat",0x80000000|(hot&&variant==="other comparison"?5:4));
      words.push(abc(Opcode.MODK,8,7,hot&&variant==="other remainder"?7:6));
      if(hot)branch(Opcode.JUMP,0,variant==="other exit"?"step":"remainder");
    };
    words.push(abc(Opcode.MOVE,3,2),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    branch(Opcode.FORNPREP,3,"zero");mark("gate");branch(Opcode.JUMPIF,0,"hot");
    packet(false);
    // The fall-through reaches the remainder test without an explicit jump.
    mark("remainder");branch(Opcode.JUMPXEQKN,8,"step",0x80000008);
    branch(Opcode.JUMP,0,"concat");
    mark("hot");packet(true);
    mark("concat");
    words.push(abc(Opcode.MOVE,9,6),abc(Opcode.MOVE,10,7),abc(Opcode.CONCAT,6,9,10));
    mark("step");branch(Opcode.FORNLOOP,3,"hot");
    words.push(ad(Opcode.LOADN,7,4),abc(Opcode.RETURN,6,3));
    mark("zero");words.push(ad(Opcode.LOADN,7,9),abc(Opcode.RETURN,6,3));
    for(const [pc,op,a,to] of jumps)words[pc]=ad(op,a,labels.get(to)!-pc-1);
    const body=proto({numParams:7,maxStackSize:11,constants:[
      {kind:"string",value:"type"},{kind:"string",value:"typeof"},
      {kind:"import",path:["type"]},{kind:"import",path:["typeof"]},
      {kind:"string",value:"number"},{kind:"string",value:"string"},
      {kind:"number",value:2},{kind:"number",value:3},{kind:"number",value:0},
    ],instructions:words});
    const before=decode(body).module.prototypes[0]!;
    const after=shareCopiedNumericPretests(before);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===labels.get("gate")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([labels.get("gate")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const decompiled=sourceOf(proto({children:[body],
      instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-pretest-"));
    try{
      const file=join(dir,"effects.luau");
      writeFileSync(file,`
local run=(function()
${decompiled}
end)()
for _,flag in ipairs({false,true}) do
  local values=setmetatable({}, {__index=function(_,key)
    print("read",key)
    if key==2 then return "-" end
    return key
  end})
  print(run(flag,values,3,nil,nil,nil,"x"))
  print(run(flag,values,0,nil,nil,nil,"x"))
end
`);
      expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
        "read\t1\nread\t2\nread\t3\nx-\t4\nx\t9\n".repeat(2),
      );
    }finally{rmSync(dir,{recursive:true,force:true});}
  },
);
