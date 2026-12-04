import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {shareNestedRepeatEntryPackets} from "../src/decode/NestedRepeatEntryPackets.ts";
import {abc,ad,decode,Opcode,proto,CaptureType} from "./helpers.ts";

type Witness="same"|"changed multiplier"|"zero trip"|"owner observed"|"poll";
const capture=proto({numUpvalues:2,maxStackSize:2,instructions:[
  abc(Opcode.GETUPVAL,0,0),abc(Opcode.GETUPVAL,1,1),abc(Opcode.ADD,0,0,1),abc(Opcode.RETURN,0,2),
]});
const witness=(mode:Witness)=>proto({children:[capture],numParams:1,maxStackSize:10,instructions:[
  abc(Opcode.NEWTABLE,2),0,
  ad(Opcode.LOADN,3,mode==="zero trip"?3:0),
  ad(Opcode.JUMPIFNOT,0,28), // head 32
  ad(Opcode.LOADN,4,3),ad(Opcode.LOADN,5,1),abc(Opcode.ADD,3,3,5),abc(Opcode.MOVE,4,3),
  ad(Opcode.JUMPIFNOT,6,4), // cold packet 13
  ad(Opcode.LOADN,5,100),abc(Opcode.MUL,6,4,5),
  abc(Opcode.LENGTH,7,2),ad(mode==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,3), // common work 16
  ad(Opcode.LOADN,5,mode==="changed multiplier"?101:100),abc(Opcode.MUL,6,4,5),
  abc(Opcode.LENGTH,7,2),
  ad(Opcode.LOADN,5,1),abc(Opcode.ADD,7,7,5),
  ad(Opcode.NEWCLOSURE,8,0),abc(Opcode.CAPTURE,CaptureType.VAL,6),abc(Opcode.CAPTURE,CaptureType.REF,4),
  abc(Opcode.SETTABLE,mode==="owner observed"?2:8,2,7),
  abc(Opcode.SUB,4,4,5),ad(Opcode.LOADN,5,2),abc(Opcode.SUB,9,3,5),
  ad(Opcode.JUMPIFLE,4,4),9, // close 30
  ad(Opcode.LOADN,5,100),abc(Opcode.MUL,6,4,5),ad(Opcode.JUMP,0,-19), // canonical length 11
  abc(Opcode.CLOSEUPVALS,4),ad(Opcode.JUMPBACK,0,0),
  ad(Opcode.LOADN,4,3),ad(Opcode.JUMPIFNOTLT,3,6),4, // exit 40
  ad(Opcode.LOADN,5,1),abc(Opcode.ADD,3,3,5),abc(Opcode.MOVE,4,3),
  ad(Opcode.JUMPIFNOT,6,-26),ad(Opcode.JUMP,0,-31),
  abc(Opcode.RETURN,2,2),
]});

it.each(["same","changed multiplier","zero trip","owner observed","poll"] as const)(
  "shares only equivalent first and repeated packets (%s)",mode=>{
    const p=decode(witness(mode)).module.prototypes.at(-1)!;
    const out=shareNestedRepeatEntryPackets(p);
    if(mode!=="same"){expect(out).toBe(p);return;}
    expect(out).not.toBe(p);
    expect(out.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:32});
    expect(out.instructions.find(i=>i.pc===13)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:9});
    for(const pc of [18,19,20,21,30,31]){
      expect(out.instructions.find(i=>i.pc===pc)?.rawWord).toBe(p.instructions.find(i=>i.pc===pc)?.rawWord);
    }
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)(
  "runs the frozen continued and nested capture loops with the original trace",()=>{
    const bytes=readFileSync(new URL("./fixtures/native-shared-nested-repeat-entry/until_scope.O1g2+x6.luauc",import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("d4c8846fb24c60ba3703630a89994fcb91925f375fed0a1ee2a9ffe0fa1935b5");
    const q=decompile(bytes,{opcodeEncoding:"official"});
    if(!q.ok)throw Error(q.error);
    expect(q.validation).toEqual([]);
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-nested-repeat-"));
    try{
      const path=join(dir,"run.luau");writeFileSync(path,q.source);
      expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:8000})).toBe(
        "3\t3\t4\t5\t7\nrounds\t2\n2,4,6,8\t8\n1:4:4 2:2:2 3:3:2 4:1:1 5:2:1\n99,-1,200,100,301,201\n0,3,6,9\t12\n");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
