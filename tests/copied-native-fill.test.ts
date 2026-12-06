import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.js";
import {abc,ad,CaptureType,decode,importConst,Opcode,proto,sourceOf,strings} from "./helpers.ts";

it.each(["same","different import","different key","poll","captured call slot"] as const)(
  "joins exact native fill packets without changing their effects (%s)", variant => {
    const child = proto({numUpvalues:1, maxStackSize:1,
      instructions:[abc(Opcode.GETUPVAL,0,0),abc(Opcode.RETURN,0,2)]});
    const before = decode(proto({numParams:1,maxStackSize:9,children:[child],
      constants:[...strings("string","char","byte"),importConst(["string","char"]),importConst(["string","byte"])],
      instructions:[
        abc(Opcode.NEWTABLE,2),0,
        ad(Opcode.LOADN,3,70),ad(Opcode.LOADN,5,65),ad(Opcode.LOADN,4,1),
        ad(Opcode.FORNPREP,3,16),                  // 5 -> 22
        ad(Opcode.JUMPIFNOT,0,8),                  // 6 -> 15
        abc(Opcode.FASTCALL1,42,5,3),              // 7 -> 12
        abc(Opcode.MOVE,7,5),ad(Opcode.GETIMPORT,6,variant==="different import"?4:3),
        variant==="different import"?0x80000800:0x80000400,
        abc(Opcode.CALL,6,2,2),
        abc(Opcode.SETTABLE,5,2,variant==="different key"?0:6),
        ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,7),abc(Opcode.NOP),
        abc(Opcode.FASTCALL1,42,5,3),              // 15 -> 20
        abc(Opcode.MOVE,7,5),ad(Opcode.GETIMPORT,6,3),0x80000400,
        abc(Opcode.CALL,6,2,2),
        abc(Opcode.SETTABLE,5,2,6),
        ad(Opcode.FORNLOOP,3,-7),                  // 21 -> 15
        ad(Opcode.NEWCLOSURE,8,0),abc(Opcode.CAPTURE,CaptureType.REF,variant==="captured call slot"?6:2),
        abc(Opcode.CLOSEUPVALS,2),abc(Opcode.RETURN,8,2),
      ]})).module.prototypes.at(-1)!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant!=="same") {expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===6)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:15});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([6]);
  });

it.each(["same","different method","different argument","different result"] as const)(
  "shares an exact method, index arithmetic and the same table write (%s)", variant => {
    const fixture = proto({numParams:2,maxStackSize:12,
      constants:[...strings("sub","other"),{kind:"number",value:1}],
      instructions:[
        abc(Opcode.NEWTABLE,2),0,
        ad(Opcode.LOADN,3,3),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1),
        ad(Opcode.FORNPREP,3,16),                  // 5 -> 22
        abc(Opcode.MOVE,9,5),abc(Opcode.MOVE,10,5),
        abc(Opcode.NAMECALL,7,1),0,abc(Opcode.CALL,7,4,2),abc(Opcode.SUBK,6,5,2),
        ad(Opcode.JUMP,0,7),                      // 12 -> 20
        abc(Opcode.MOVE,9,variant==="different argument"?0:5),abc(Opcode.MOVE,10,5),
        abc(Opcode.NAMECALL,7,1),variant==="different method"?1:0,
        abc(Opcode.CALL,7,4,variant==="different result"?3:2),abc(Opcode.SUBK,6,5,2),
        abc(Opcode.NOP),
        abc(Opcode.SETTABLE,6,2,7),
        ad(Opcode.FORNLOOP,3,-9),                  // 21 -> 13
        abc(Opcode.RETURN,2,2),
      ]});
    const before = decode(fixture).module.prototypes[0]!;
    const after = shareNumericFirstEntryPackets(before);
    if (variant!=="same") {expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===6)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:13});
    expect([...before.code].flatMap((op,pc)=>op===after.code[pc]?[]:[pc])).toEqual([6]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-copied-method-fill-"));
    try {
      const script=join(dir,"observe.luau");
      const factory=proto({children:[fixture],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
      writeFileSync(script,`
local subject=assert(loadstring(${JSON.stringify(sourceOf(factory))}))()
local seen={}
local receiver={}
function receiver:sub(a,b)
    assert(self==receiver and a==b)
    seen[#seen+1]=a
    return "value"..a
end
local result=subject(nil,receiver)
assert(result.value1==0 and result.value2==1 and result.value3==2)
assert(table.concat(seen,",")=="1,2,3")
print("ok")
`);
      expect(execFileSync(vm,["-O1",script],{encoding:"utf8",timeout:6000}).trim()).toBe("ok");
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });

it.each(["same exit","different exit callback","different exit arity"] as const)(
  "rejoins cloned reader exits only when the callback and dynamic effects agree (%s)", variant => {
    const words:number[]=[];
    const labels=new Map<string,number>();
    const edges:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,words.length);
    const jump=(opcode:Opcode,a:number,to:string,aux?:number)=>{
      edges.push([words.length,opcode,a,to]);
      words.push(0); if(aux!==undefined)words.push(aux);
    };
    const read=(slot:number,arity=2)=>words.push(abc(Opcode.GETUPVAL,7,slot),abc(Opcode.CALL,7,1,arity));
    words.push(ad(Opcode.LOADN,3,2),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1));
    jump(Opcode.FORNPREP,3,"skip");
    label("cold"); jump(Opcode.JUMPIF,0,"hot"); read(0);
    jump(Opcode.JUMPXEQKN,7,"step",0); jump(Opcode.JUMP,0,"store");
    label("hot"); read(0); jump(Opcode.JUMPXEQKN,7,"step",0);
    label("store"); words.push(abc(Opcode.SETTABLE,7,2,5));
    label("step"); jump(Opcode.FORNLOOP,3,"hot");
    label("exit"); jump(Opcode.JUMPIF,1,"skip"); read(1); jump(Opcode.JUMP,0,"done");
    label("skip"); read(variant==="different exit callback"?0:1,variant==="different exit arity"?3:2);
    label("done"); words.push(abc(Opcode.RETURN,7,2));
    for(const [pc,opcode,a,to] of edges)words[pc]=ad(opcode,a,labels.get(to)!-pc-1);
    const before=decode(proto({numParams:3,numUpvalues:2,maxStackSize:9,
      constants:[{kind:"number",value:3}],instructions:words})).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same exit"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("cold"))).toMatchObject({
      opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNPREP)?.jumpTarget).toBe(labels.get("exit"));
    expect(after.instructions.find(i=>i.pc===labels.get("exit"))).toMatchObject({
      opcode:Opcode.JUMP,jumpTarget:labels.get("exit")!+1});
  });

it.each(["same","different field","scratch returned"] as const)(
  "shares a two-word lookup before a continuing native step (%s)", variant=>{
    const before=decode(proto({numParams:3,maxStackSize:9,constants:[
      ...strings("field","other"),{kind:"number",value:1}],
      instructions:[
        ad(Opcode.LOADN,3,3),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,4,1),
        ad(Opcode.FORNPREP,3,10),                    // 3 -> 14
        abc(Opcode.GETTABLEKS,8,1),variant==="different field"?1:0,
        abc(Opcode.MOVE,6,8),abc(Opcode.SUBK,7,5,2),
        ad(Opcode.JUMP,0,3),                         // 8 -> 12
        abc(Opcode.GETTABLEKS,6,1),0,
        abc(Opcode.SUBK,7,5,2),
        abc(Opcode.SETTABLE,6,2,7),
        ad(Opcode.FORNLOOP,3,-5),                     // 13 -> 9
        abc(Opcode.RETURN,variant==="scratch returned"?8:2,2),
      ]})).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
    expect(after.instructions.find(i=>i.pc===5)?.opcode).toBe(Opcode.NOP);
    expect(after.instructions.find(i=>i.pc===6)?.originalPc).toBe(6);
  });
