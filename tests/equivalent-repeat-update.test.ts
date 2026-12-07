import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareEquivalentRepeatUpdate} from "../src/decode/NormalizeControlFlow.ts";
import {abc,ad,CaptureType,compile,decode,Opcode,proto} from "./helpers.ts";

it.each(["same","different operand","different condition","different exit","different refresh"] as const)(
  "shares only genuinely identical repeat routes (%s)",variant=>{
    const data=proto({numParams:1,numUpvalues:2,maxStackSize:4,
      constants:[{kind:"number",value:2},{kind:"number",value:5},{kind:"number",value:1}],
      instructions:[
        abc(Opcode.GETUPVAL,1,0),
        abc(Opcode.MULK,2,1,0),
        ad(Opcode.JUMPIFNOT,0,7),
        abc(Opcode.MODK,3,variant==="different operand"?1:2,1),
        abc(Opcode.SETUPVAL,3,0),
        abc(Opcode.GETUPVAL,3,0),
        ad(Opcode.JUMPXEQKN,3,variant==="different exit"?10:9),
        variant==="different condition"?2:0x80000002,
        abc(Opcode.GETUPVAL,1,variant==="different refresh"?1:0),
        ad(Opcode.JUMP,0,-9),
        abc(Opcode.MODK,3,2,1),
        abc(Opcode.SETUPVAL,3,0),
        abc(Opcode.GETUPVAL,3,0),
        ad(Opcode.JUMPXEQKN,3,2),0x80000002,
        ad(Opcode.JUMPBACK,0,-16),
        abc(Opcode.RETURN,3,2),abc(Opcode.RETURN,1,2),
      ],
    });
    const decoded=decode(data).module;
    const before=decoded.prototypes[decoded.mainProtoId]!;
    const after=shareEquivalentRepeatUpdate(before);
    if(variant!=="same"){expect(after).toBe(before);return;}
    expect(after.instructions.find(i=>i.pc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:10});
    expect([...after.code].flatMap((word,pc)=>before.code[pc]===word?[]:[pc])).toEqual([2]);

    const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
    const root=(child:typeof data)=>proto({children:[child],maxStackSize:7,constants:[{kind:"string",value:"print"}],
      instructions:[
        ad(Opcode.LOADN,0,3),ad(Opcode.LOADN,1,4),ad(Opcode.NEWCLOSURE,2,0),
        abc(Opcode.CAPTURE,CaptureType.REF,0),abc(Opcode.CAPTURE,CaptureType.REF,1),
        ...[0,1].flatMap(entry=>[
          ad(Opcode.LOADN,0,3),abc(Opcode.MOVE,4,2),abc(Opcode.LOADB,5,entry),abc(Opcode.CALL,4,2,2),
          abc(Opcode.GETGLOBAL,3),0,abc(Opcode.MOVE,5,0),abc(Opcode.MOVE,6,1),abc(Opcode.CALL,3,4,1),
        ]),
        abc(Opcode.CLOSEUPVALS,0),abc(Opcode.RETURN,0,1),
      ],
    });
    const dir=mkdtempSync(join(tmpdir(),"luvex-repeat-update-"));
    try{
      for(const [tag,child] of [["before",data],["after",{...data,instructions:[...after.code]}]] as const){
        const file=join(dir,tag+".luauc");
        writeFileSync(file,compile(root(child)));
        expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("2\t2\t4\n".repeat(2));
      }
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
