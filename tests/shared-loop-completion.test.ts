import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,Opcode,proto,sourceOf} from "./helpers.ts";

function chunk() {
  const worker=proto({numParams:4,maxStackSize:10,instructions:[
    abc(Opcode.MOVE,4,0,0), // bound
    ad(Opcode.LOADN,5,1),  // step
    ad(Opcode.LOADN,6,1),  // initial
    ad(Opcode.FORNPREP,4,2),
    ad(Opcode.JUMPIF,1,5), // bypass normal condition
    ad(Opcode.FORNLOOP,4,-2),
    ad(Opcode.JUMPIFNOT,2,3),
    abc(Opcode.MOVE,8,3,0),
    ad(Opcode.LOADN,9,9),
    ad(Opcode.JUMP,0,2),
    abc(Opcode.MOVE,8,3,0),
    ad(Opcode.LOADN,9,7),
    abc(Opcode.CALL,8,2,2),
    abc(Opcode.RETURN,8,2,0),
  ]});
  return proto({maxStackSize:2,children:[worker],
    instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0)]});
}

it("preserves disjoint loop completion and bypass including effect order",()=>{
  const source=sourceOf(chunk());
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-loop-completion-"));
  try{
    const path=join(dir,"roundtrip.luau");
    writeFileSync(path,`
local f=assert(loadstring(${JSON.stringify(source)}))()
local trace={}
local function effect(value) trace[#trace+1]=value return value+1 end
assert(f(0,false,false,effect)==8)
assert(f(3,false,false,effect)==8)
assert(f(3,false,true,effect)==10)
assert(f(3,true,true,effect)==8)
assert(table.concat(trace,",")=="7,7,9,7")
print("verified")
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:6000}).trim()).toBe("verified");
  }finally{rmSync(dir,{force:true,recursive:true});}
});
