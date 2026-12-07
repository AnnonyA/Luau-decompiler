import {expect,it} from "vitest";
import {shareIdenticalVarargLanes} from "../src/decode/ShareIdenticalVarargLanes.js";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

function sample(different = false) {
  return proto({numParams:2,maxStackSize:8,isVararg:true,instructions:[
    abc(Opcode.NEWTABLE,2,1),0,ad(Opcode.LOADN,3,7),
    abc(Opcode.SETTABLE,3,2,1),ad(Opcode.JUMPIF,0,5),
    abc(Opcode.GETVARARGS,3),abc(Opcode.SETLIST,2,3,0),1,
    abc(Opcode.MOVE,6,2),ad(Opcode.JUMP,0,4),
    abc(Opcode.GETVARARGS,3),abc(Opcode.SETLIST,2,3,0),1,
    abc(Opcode.MOVE,6,different?1:2),
    abc(Opcode.RETURN,6,2),
  ]});
}

it("keeps one keyed field and the full selected vararg packet",()=>{
  const bytes=sample(), before=decode(bytes).module.prototypes[0]!;
  const after=shareIdenticalVarargLanes(before);
  expect(after.instructions.find(i=>i.pc===4)?.opcode).toBe(Opcode.NOP);
  const out=nativeChildOutput(bytes,`
local a=run(true,"key",11,nil,13)
local b=run(false,"key")
print(a.key,a[1],a[2],a[3])
print(b.key,b[1],b[2],b[3])
`);
  if(out!==undefined)expect(out).toBe("7\t11\tnil\t13\n7\tnil\tnil\tnil\n");
});

it("does not remove a selector whose continuations return different values",()=>{
  const bytes=sample(true), before=decode(bytes).module.prototypes[0]!;
  expect(shareIdenticalVarargLanes(before)).toBe(before);
  const out=nativeChildOutput(bytes,`
print(run(true,"key",11))
print(run(false,"key",11)[1])
`);
  if(out!==undefined)expect(out).toBe("key\n11\n");
});
