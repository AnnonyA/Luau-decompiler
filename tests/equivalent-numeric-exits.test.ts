import {expect,it} from "vitest";
import {shareEquivalentNumericExit} from "../src/decode/ShareTypedNumericFrontiers.js";
import {abc,ad,decode,Opcode as O,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

function make(observableExit=false) {
  const words:number[] = [], labels=new Map<string,number>(), jumps:Array<[number,O,number,string]>=[];
  const add=(...w:number[])=>words.push(...w);
  const label=(s:string)=>labels.set(s,words.length);
  const jump=(op:O,a:number,target:string)=>{jumps.push([words.length,op,a,target]);add(0);};
  add(abc(O.MOVE,4,0),ad(O.LOADN,5,1),ad(O.LOADN,6,1),ad(O.LOADN,9,0));
  label("prep");
  jump(O.FORNPREP,4,"zero");
  add(abc(O.GETTABLE,7,1,6),abc(O.MOVE,8,7));
  label("head");
  add(ad(O.LOADN,11,2),ad(O.LOADN,12,1),ad(O.LOADN,13,1));
  jump(O.FORNPREP,11,"inner-done");
  label("inner");
  add(abc(O.ADD,9,9,8));
  jump(O.FORNLOOP,11,"inner");
  label("inner-done");
  jump(O.FORNLOOP,4,"warm");
  label("exhausted");
  add(abc(O.NEWTABLE,10,0),1);
  if(observableExit)add(ad(O.LOADN,9,42));
  jump(O.JUMP,0,"exit");
  label("warm");
  add(abc(O.GETTABLE,8,2,6));
  jump(O.JUMP,0,"head");
  label("zero");
  add(abc(O.NEWTABLE,10,0),1);
  jump(O.JUMP,0,"exit");
  label("exit");
  add(abc(O.SETTABLEN,9,10,0),abc(O.RETURN,10,2));
  for(const [pc,op,a,target] of jumps)words[pc]=ad(op,a,labels.get(target)!-pc-1);
  return {bytes:proto({numParams:3,maxStackSize:16,instructions:words}),labels};
}

it("shares only the exit setup while retaining distinct first and later iterations",()=>{
  const {bytes,labels}=make(), before=decode(bytes).module.prototypes[0]!;
  let prep:number|undefined;
  const rewritten=shareEquivalentNumericExit(before,pc=>{prep=pc;});
  expect(prep).toBe(labels.get("prep"));
  expect(rewritten.instructions.find(i=>i.pc===labels.get("exhausted"))).toMatchObject({
    opcode:O.JUMP,jumpTarget:labels.get("zero"),
  });
  const output=nativeChildOutput(bytes,`
local a=setmetatable({}, {__index=function(_,i) print("first",i); return 10*i end})
local b=setmetatable({}, {__index=function(_,i) print("later",i); return 100*i end})
print(run(3,a,b)[1])
print(run(0,a,b)[1])
`);
  if(output!==undefined)expect(output).toBe("first\t1\nlater\t2\nlater\t3\n1020\n0\n");
});

it("does not merge empty allocations if their continuations observe different values",()=>{
  const before=decode(make(true).bytes).module.prototypes[0]!;
  let changed=false;
  expect(shareEquivalentNumericExit(before,()=>{changed=true;})).toBe(before);
  expect(changed).toBe(false);
});
