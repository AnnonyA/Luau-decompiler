import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareNumericFirstEntryPackets} from "../src/decode/NumericFirstEntryPackets.js";
import {abc,ad,decode,Opcode,proto,sourceOf,strings} from "./helpers.ts";

type Variant = "same" | "copies exit" | "different argument" | "different arity" | "different destination" | "different exit";
function fixture(variant: Variant) {
  const words: number[]=[];
  const copiesExit=variant==="copies exit"||variant==="different exit";
  const labels=new Map<string,number>();
  const edges: Array<[number,Opcode,number,string]>=[];
  const label=(name:string)=>labels.set(name,words.length);
  const jump=(op:Opcode,a:number,name:string)=>{edges.push([words.length,op,a,name]);words.push(0);};
  words.push(abc(Opcode.MOVE,4,2),abc(Opcode.NEWTABLE,3),0,ad(Opcode.LOADN,6,1),ad(Opcode.LOADN,5,1));
  jump(Opcode.FORNPREP,4,copiesExit?"zero":"follow");
  label("cold"); jump(Opcode.JUMPIF,0,"hot");
  words.push(abc(Opcode.GETTABLEKS,7,1),0,
    abc(Opcode.MOVE,8,variant==="different argument"?2:6),
    abc(Opcode.CALL,7,2,variant==="different arity"?3:2),
    abc(Opcode.SUBK,9,6,1),abc(Opcode.SETTABLE,7,variant==="different destination"?1:3,9));
  jump(Opcode.JUMP,0,"latch");
  label("hot"); jump(Opcode.JUMPIFNOT,1,"fallback");
  words.push(abc(Opcode.GETTABLEKS,10,1),0,abc(Opcode.MOVE,7,10));
  jump(Opcode.JUMP,0,"lookup");
  label("fallback"); words.push(abc(Opcode.GETTABLEKS,7,1),0);
  label("lookup"); words.push(abc(Opcode.MOVE,8,6),abc(Opcode.CALL,7,2,2),
    abc(Opcode.SUBK,9,6,1),abc(Opcode.SETTABLE,7,3,9));
  label("latch"); jump(Opcode.FORNLOOP,4,"hot");
  if(copiesExit){
    words.push(ad(Opcode.LOADN,8,7));
    jump(Opcode.JUMP,0,"follow");
    label("zero"); words.push(ad(Opcode.LOADN,8,variant==="different exit"?9:7));
  }
  label("follow"); words.push(abc(Opcode.RETURN,3,2));
  for (const [pc,op,a,target] of edges) words[pc]=ad(op,a,labels.get(target)!-pc-1);
  return {code:proto({numParams:3, maxStackSize:11, instructions:words,
    constants:[...strings("map"),{kind:"number",value:1}]}),
    cold:labels.get("cold")!, hot:labels.get("hot")!};
}

it.each(["same","copies exit","different argument","different arity","different destination","different exit"] as const)(
  "shares fixed callbacks and their store only when both first-trip paths agree (%s)",variant=>{
    const input=fixture(variant);
    const before=decode(input.code).module.prototypes[0]!;
    const after=shareNumericFirstEntryPackets(before);
    if(variant!=="same"&&variant!=="copies exit") {expect(after).toBe(before);return;}
    expect(after.instructions.find(op=>op.pc===input.cold)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:input.hot});
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-numeric-callback-fill-"));
    try {
      const path=join(dir,"fill.luau");
      const factory=proto({children:[input.code],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
      writeFileSync(path,`
local f=assert(loadstring(${JSON.stringify(sourceOf(factory))}))()
for _,guard in ipairs({false,true}) do
    local effects={}
    local v=setmetatable({}, {__index=function(_,key)
        assert(key=="map")
        effects[#effects+1]="get"
        return function(n)
            effects[#effects+1]="call"..n
            return n*10, -1
        end
    end})
    assert(next(f(guard,v,0))==nil and #effects==0)
    local out=f(guard,v,3)
    assert(out[0]==10 and out[1]==20 and out[2]==30 and out[3]==nil)
    assert(table.concat(effects,",")=="get,call1,get,call2,get,call3")
end
print("ok")
`);
      expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000}).trim()).toBe("ok");
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
