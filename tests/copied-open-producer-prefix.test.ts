import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {factorOpenArgumentEntries} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

function packet(variant: "same"|"different base"|"fixed result"|"intervening effect"){
  const effects=variant==="intervening effect"?[abc(Opcode.SETUPVAL,2,0)]:[];
  return proto({numParams:6,numUpvalues:variant==="intervening effect"?1:0,maxStackSize:11,instructions:[
    abc(Opcode.MOVE,6,1),abc(Opcode.MOVE,7,5),abc(Opcode.CALL,7,1,2),
    abc(Opcode.MOVE,8,0),abc(Opcode.MOVE,10,4),abc(Opcode.CALL,10,1,2),
    ad(Opcode.JUMPIFNOT,10,3+effects.length),
    abc(Opcode.MOVE,9,2),abc(Opcode.CALL,8,2,variant==="fixed result"?2:0),
    ...effects,ad(Opcode.JUMP,0,2),
    abc(Opcode.MOVE,9,3),abc(Opcode.CALL,variant==="different base"?9:8,2,0),
    abc(Opcode.CALL,6,0,2),abc(Opcode.RETURN,6,2),
  ]});
}

it.each(["same","different base","fixed result","intervening effect"] as const)(
  "shares only matching open producers and retains the fixed prefix (%s)",variant=>{
    const m=decode(packet(variant)).module, before=m.prototypes[m.mainProtoId]!;
    const after=factorOpenArgumentEntries(before,true);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions[8]).toMatchObject({opcode:Opcode.JUMP,jumpTarget:11});
    expect(after.instructions[7]).toMatchObject({opcode:Opcode.MOVE,a:9,b:2});
    expect(after.instructions[10]).toMatchObject({opcode:Opcode.MOVE,a:9,b:3});
  });

it("retains side effects, zero results and interior/trailing nils in native Luau",()=>{
  const source=sourceOf(proto({children:[packet("same")],maxStackSize:1,instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]}));
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm){expect(source).not.toMatch(/if[^\n]*then[^\n]*\([^\n]*else[^\n]*\(/);return;}
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-prefix-"));
  try{
    const path=join(dir,"case.luau");
    writeFileSync(path,`
local rebuilt = (function()
${source}
end)()
local function producer(x)
    print("producer", x)
    if x == 0 then return end
    return "a", nil, "b", nil
end
local function observer(...)
    print("observer", select("#", ...), ...)
    return select("#", ...)
end
local function fixed()
    print("fixed")
    return "prefix"
end
for _, goLeft in {true, false} do
    local function guard()
        print("guard", goLeft)
        return goLeft
    end
    print("result", rebuilt(producer, observer, 0, 1, guard, fixed))
end
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
      "fixed\nguard\ttrue\nproducer\t0\nobserver\t1\tprefix\nresult\t1\n"+
      "fixed\nguard\tfalse\nproducer\t1\nobserver\t5\tprefix\ta\tnil\tb\tnil\nresult\t5\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
