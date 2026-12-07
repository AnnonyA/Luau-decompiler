import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareGuardedIndexedCycleEntry} from "../src/decode/ShareGuardedIndexedCycleEntry.js";
import {abc,ad,decode,Opcode,proto,compile} from "./helpers.ts";

it.each(["same entries","different key","different target","live scratch","correlated scratch"] as const)(
  "shares the cyclic lookup only when both paths and their live slots agree (%s)",variant=>{
    const w:number[]=[], labels=new Map<string,number>(), branches:Array<[number,Opcode,number,string]>=[];
    const label=(name:string)=>labels.set(name,w.length);
    const jump=(op:Opcode,r:number,to:string)=>{branches.push([w.length,op,r,to]);w.push(0);};
    w.push(ad(Opcode.LOADN,4,1));
    label("entry");jump(Opcode.JUMPIFNOT,0,"hot");
    w.push(abc(Opcode.MOVE,5,3));jump(Opcode.JUMPIFNOT,5,"test");
    w.push(abc(Opcode.GETTABLE,6,1,variant==="different key"?0:4));
    label("test");jump(Opcode.JUMPIFNOT,5,"fallback");
    w.push(abc(Opcode.MOVE,7,6));jump(Opcode.JUMP,0,"coldFields");
    label("fallback");w.push(abc(Opcode.GETTABLE,7,1,4));
    label("coldFields");w.push(abc(Opcode.GETTABLEKS,8,7),0);
    jump(Opcode.JUMPIF,2,"done");jump(Opcode.JUMP,0,"step");
    label("hot");w.push(abc(Opcode.GETTABLE,7,1,4),abc(Opcode.GETTABLEKS,8,7),0);
    jump(Opcode.JUMPIFNOT,2,variant==="different target"?"done":"step");
    jump(Opcode.JUMP,0,"done");
    label("step");
    if(variant==="live scratch")w.push(abc(Opcode.MOVE,8,6));
    if(variant==="correlated scratch"){
      w.push(abc(Opcode.MOVE,5,8));
      jump(Opcode.JUMPIFNOT,5,"secondTest");
      w.push(abc(Opcode.MOVE,6,8));
      label("secondTest");jump(Opcode.JUMPIFNOT,5,"increment");
      w.push(abc(Opcode.MOVE,8,6));
    }
    label("increment");w.push(abc(Opcode.ADDK,4,4,1));
    jump(Opcode.JUMPXEQKN,4,"limit");w.push(2);
    jump(Opcode.JUMPBACK,0,"hot");
    label("limit");label("done");w.push(abc(Opcode.RETURN,8,2));
    for(const [pc,op,r,to] of branches)w[pc]=ad(op,r,labels.get(to)!-pc-1);
    const data=proto({numParams:4,maxStackSize:9,
      constants:[{kind:"string",value:"v"},{kind:"number",value:1},{kind:"number",value:3}],
      instructions:w});
    const before=decode(data).module.prototypes[0]!;
    const after=shareGuardedIndexedCycleEntry(before);
    if(variant!=="same entries"&&variant!=="correlated scratch"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===labels.get("entry")))
      .toMatchObject({opcode:Opcode.JUMP,jumpTarget:labels.get("hot")});
    expect([...after.code].flatMap((word,pc)=>before.code[pc]===word?[]:[pc])).toEqual([labels.get("entry")]);
    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const observer=proto({numParams:2,maxStackSize:5,constants:[
      {kind:"string",value:"print"},{kind:"string",value:"index"},{kind:"string",value:"v"},
    ],instructions:[
      abc(Opcode.GETGLOBAL,2),0,ad(Opcode.LOADK,3,1),abc(Opcode.MOVE,4,1),abc(Opcode.CALL,2,3,1),
      abc(Opcode.NEWTABLE,2),0,abc(Opcode.SETTABLEKS,1,2),2,abc(Opcode.RETURN,2,2),
    ]});
    const root=(child:typeof data)=>proto({children:[child,observer],maxStackSize:8,constants:[
      {kind:"string",value:"setmetatable"},{kind:"string",value:"__index"},{kind:"string",value:"print"},
    ],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.GETGLOBAL,1),0,
      abc(Opcode.NEWTABLE,2),0,abc(Opcode.NEWTABLE,3),0,ad(Opcode.NEWCLOSURE,4,1),
      abc(Opcode.SETTABLEKS,4,3),1,abc(Opcode.CALL,1,3,2),
      ...[1,0].flatMap(entry=>[0,1].flatMap(done=>[
        abc(Opcode.MOVE,3,0),abc(Opcode.LOADB,4,entry),abc(Opcode.MOVE,5,1),abc(Opcode.LOADB,6,done),
        abc(Opcode.LOADB,7,1-done),abc(Opcode.CALL,3,5,2),abc(Opcode.GETGLOBAL,2),2,abc(Opcode.CALL,2,2,1),
      ])),
      abc(Opcode.RETURN,0,1),
    ]});
    const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-cycle-"));
    try{
      for(const [tag,child] of [["before",data],["after",{...data,instructions:[...after.code]}]] as const){
        const file=join(dir,tag+".luauc");
        writeFileSync(file,compile(root(child)));
        expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(
          "index\t1\nindex\t2\n2\nindex\t1\n1\n".repeat(2));
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
