import {expect,it} from "vitest";
import {abc,ad,CaptureType,Opcode,proto,sourceOf,strings} from "./helpers.ts";

it.each(["closed", "live write", "reads control", "open cell", "poll"] as const)(
  "only recovers a step-less body when its private frame may be discarded (%s)", variant => {
    const reader = proto({maxStackSize:1,numUpvalues:1,
      instructions:[abc(Opcode.GETUPVAL,0),abc(Opcode.RETURN,0,2)]});
    const captures = variant === "open cell" ? [
      ad(Opcode.LOADN,6,0),ad(Opcode.NEWCLOSURE,8,0),abc(Opcode.CAPTURE,CaptureType.REF,6),
      abc(Opcode.SETGLOBAL,8),3,
    ] : [];
    const body = [
      ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMPIFNOT,1,variant === "poll" ? 0 : 4),
      abc(Opcode.GETGLOBAL,5),0,variant === "reads control" ? abc(Opcode.MOVE,6,4) : ad(Opcode.LOADK,6,1),
      ad(Opcode.JUMP,0,3),abc(Opcode.GETGLOBAL,5),0,ad(Opcode.LOADK,6,2),abc(Opcode.CALL,5,2,1),
    ];
    const worker = proto({maxStackSize:9,numParams:2,children:[reader],constants:strings("print","left","right","observer"),
      instructions:[
        ...captures,abc(Opcode.MOVE,2,0),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
        ad(Opcode.FORNPREP,2,body.length),...body,
        ad(Opcode.LOADN,2,43),abc(Opcode.LOADNIL,3),
        ...(variant === "live write" ? [abc(Opcode.RETURN,6,2)] : [abc(Opcode.RETURN,2,3)]),
      ]});
    const output = sourceOf(proto({maxStackSize:1,children:[worker],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
    expect(/for \w+ = 1,/.test(output)).toBe(variant === "closed");
  },
);
