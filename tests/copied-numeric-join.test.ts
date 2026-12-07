import {expect,it} from "vitest";
import {shareCopiedNumericJoin} from "../src/decode/ShareCopiedNumericJoin.js";
import {abc,ad,decode,Opcode,proto} from "./helpers.ts";
import {nativeChildOutput} from "./native-child-output.ts";

function sample(different = false) {
  return proto({numParams:8,maxStackSize:10,
    constants:[{kind:"number",value:10},{kind:"number",value:9},{kind:"number",value:2}],
    instructions:[
      abc(Opcode.MOVE,3,0),ad(Opcode.LOADN,4,1),ad(Opcode.LOADN,5,1),ad(Opcode.LOADN,6,0),
      ad(Opcode.FORNPREP,3,12),
      ad(Opcode.JUMPIF,1,2),ad(Opcode.JUMP,0,4),abc(Opcode.NOP),
      ad(Opcode.LOADK,8,0),ad(Opcode.JUMP,0,4),abc(Opcode.NOP),
      ad(Opcode.LOADK,7,1),ad(Opcode.LOADK,8,different?2:0),ad(Opcode.JUMP,0,0),
      abc(Opcode.MUL,6,6,8),abc(Opcode.ADD,6,6,7),ad(Opcode.FORNLOOP,3,-12),
      abc(Opcode.RETURN,6,2),
    ],
  });
}

it("shares the setup without losing either selected operand or an iteration",()=>{
  const bytes=sample(), before=decode(bytes).module.prototypes[0]!;
  const after=shareCopiedNumericJoin(before);
  expect(after.instructions.find(i=>i.pc===12)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:8});
  expect([...before.code].flatMap((word,pc)=>word===after.code[pc]?[]:[pc])).toEqual([12]);
  const out=nativeChildOutput(bytes,`
print(run(3,true,nil,nil,nil,nil,nil,4))
print(run(3,false))
print(run(0,false))
`);
  if(out!==undefined)expect(out).toBe("444\n999\n0\n");
});

it("keeps separately computed, observably different setup values",()=>{
  const bytes=sample(true), before=decode(bytes).module.prototypes[0]!;
  expect(shareCopiedNumericJoin(before)).toBe(before);
  const out=nativeChildOutput(bytes,`print(run(3,true,nil,nil,nil,nil,nil,4)); print(run(3,false))`);
  if(out!==undefined)expect(out).toBe("444\n63\n");
});
