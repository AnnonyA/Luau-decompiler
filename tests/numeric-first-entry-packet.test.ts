import {expect,it} from "vitest";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.js";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";

it.each(["same lookup","different key","retained scratch","extra lookup","ascending"] as const)(
  "routes only a proved copied first iteration to the actual native step (%s)",variant=>{
    const words=[
      ad(Opcode.LOADN,3,1),
      ad(Opcode.LOADN,5,3),
      ad(Opcode.LOADN,4,variant==="ascending"?1:-1),
      ad(Opcode.FORNPREP,3,9), // 3 -> 13
      abc(Opcode.MOVE,6,0,0),
      ad(Opcode.JUMPIFNOT,6,4), // 5 -> 10
      abc(Opcode.GETTABLE,7,1,variant==="different key"?4:5),
      variant==="extra lookup"?abc(Opcode.GETTABLE,8,1,5):ad(Opcode.JUMPIFNOT,6,2),
      abc(Opcode.MOVE,8,7,0),
      ad(Opcode.JUMP,0,1), // 9 -> 11
      abc(Opcode.GETTABLE,8,1,5),
      abc(Opcode.SETTABLE,variant==="retained scratch"?7:8,2,5),
      ad(Opcode.FORNLOOP,3,-3), // 12 -> 10
      abc(Opcode.RETURN,2,2,0),
    ];
    const before=decode(proto({numParams:3,maxStackSize:9,instructions:words})).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same lookup"){
      expect(after).toBe(before);
      return;
    }
    expect(after.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
    expect([...before.code].filter((op,n)=>op!==after.code[n])).toHaveLength(1);
    expect(after.instructions.find(i=>i.opcode===Opcode.FORNLOOP)?.jumpTarget).toBe(10);
  });

it.each(["matched fresh cell","different following guard","different product","missing close"] as const)(
  "links the initial multiplication inside a generic loop without combining distinct captures (%s)",variant=>{
    const child=proto({maxStackSize:1,numUpvalues:1,
      instructions:[abc(Opcode.GETUPVAL,0,0,0),abc(Opcode.RETURN,0,2,0)]});
    const words:number[]=[], boundaries=new Map<string,number>();
    const jumps:Array<[number,Opcode,number,string]>=[];
    const label=(s:string)=>boundaries.set(s,words.length);
    const jump=(o:Opcode,a:number,to:string,aux?:number)=>{
      jumps.push([words.length,o,a,to]);words.push(0);if(aux!==undefined)words.push(aux);
    };
    jump(Opcode.FORGPREP,0,"outerLatch");
    label("outer");
    words.push(ad(Opcode.LOADN,5,3),ad(Opcode.LOADN,7,1),ad(Opcode.LOADN,6,1));
    jump(Opcode.FORNPREP,5,"after");
    label("cold");
    words.push(ad(Opcode.LOADN,8,2),abc(Opcode.MOVE,10,4,0));
    jump(Opcode.JUMPIFNOT,10,"lateProduct");
    words.push(abc(Opcode.MUL,11,7,8));
    jump(Opcode.JUMPIFNOT,10,"lateProduct");
    words.push(abc(Opcode.MOVE,12,11,0));
    jump(Opcode.JUMP,0,"common");
    label("lateProduct");
    words.push(abc(Opcode.MUL,12,7,variant==="different product"?6:8));
    label("common");
    words.push(ad(Opcode.NEWCLOSURE,13,0),abc(Opcode.CAPTURE,1,12,0),
      variant==="missing close"?abc(Opcode.NOP):abc(Opcode.CLOSEUPVALS,12,0,0));
    jump(Opcode.FORNLOOP,5,"hot");
    jump(Opcode.JUMP,0,"after");
    label("hot");
    words.push(ad(Opcode.LOADN,8,2));
    jump(Opcode.JUMP,0,"lateProduct");
    label("after");
    jump(Opcode.JUMPIFNOT,4,"following");
    words.push(ad(Opcode.LOADN,11,9));
    label("following");
    jump(Opcode.JUMPIFNOT,variant==="different following guard"?3:4,"outerLatch");
    words.push(abc(Opcode.MOVE,9,11,0));
    label("outerLatch");
    jump(Opcode.FORGLOOP,0,"outer",2);
    words.push(abc(Opcode.RETURN,0,1,0));
    for(const [pc,op,a,to] of jumps)words[pc]=ad(op,a,boundaries.get(to)!-pc-1);
    const before=decode(proto({children:[child],numParams:3,maxStackSize:14,instructions:words})).module.prototypes.at(-1)!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="matched fresh cell"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===boundaries.get("cold"))).toMatchObject({opcode:Opcode.JUMP,jumpTarget:boundaries.get("hot")});
    expect([...before.code].filter((op,n)=>op!==after.code[n])).toHaveLength(1);
  });
