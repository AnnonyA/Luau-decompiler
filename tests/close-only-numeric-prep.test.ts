import {expect,it} from "vitest";
import {abc, ad, CaptureType, Opcode, proto, sourceOf, strings} from "./helpers.ts";

it.each(["same","live control","open cell","extra body effect","poll"] as const)(
 "recognizes a close-only prep without dropping coercion or scope effects (%s)",variant=>{
   const child=proto({numUpvalues:1,maxStackSize:1,instructions:[abc(Opcode.GETUPVAL,0),abc(Opcode.RETURN,0,2)]});
   const open=variant==="open cell"?[
     ad(Opcode.LOADN,4,9),ad(Opcode.NEWCLOSURE,5,0),abc(Opcode.CAPTURE,CaptureType.REF,4),abc(Opcode.SETGLOBAL,5),0,
   ]:[];
   const arm = [abc(Opcode.CLOSEUPVALS,4),...(
     variant==="poll"?[ad(Opcode.JUMPBACK,0,0)]:
       variant==="extra body effect"?[abc(Opcode.SETGLOBAL,0),0]:[])];
   const worker=proto({numParams:1,maxStackSize:6,children:[child],constants:strings("observer"),instructions:[
     ...open,abc(Opcode.MOVE,1,0),ad(Opcode.LOADN,2,1),ad(Opcode.LOADN,3,1),ad(Opcode.FORNPREP,1,arm.length),
     ...arm,ad(Opcode.LOADN,1,42),abc(Opcode.LOADNIL,2),
     ...(variant==="live control"?[]:[ad(Opcode.LOADN,3,0)]),abc(Opcode.RETURN,1,4),
   ]});
   const source=sourceOf(proto({maxStackSize:1,children:[worker],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]}));
   expect(/for \w+ = 1, limit do\s+break\s+end/.test(source)).toBe(variant==="same");
 });
