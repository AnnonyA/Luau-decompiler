import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {joinCopiedReferenceClosures} from "../src/decode/JoinedReferenceClosure.js";
import {abc,ad,CaptureType,compile,decode,Opcode,proto} from "./helpers.ts";

function input(variant:"same"|"different cell"|"value capture"|"poll") {
  const differingCapture=variant==="different cell"||variant==="value capture";
  return proto({
    numParams:1,
    children:[proto({numUpvalues:1,instructions:[
      abc(Opcode.GETUPVAL,0,0), abc(Opcode.LOADNIL,1), ad(Opcode.LOADN,2,77),
      abc(Opcode.LOADNIL,3), abc(Opcode.RETURN,0,5),
    ]})],
    instructions:[
      ad(Opcode.LOADN,7,-3),
      ad(Opcode.LOADN,1,10),
      ad(Opcode.JUMPIF,0,4), // 2 -> 7
      differingCapture ? abc(Opcode.NOP,0) : ad(Opcode.LOADN,1,10),
      ad(Opcode.NEWCLOSURE,2,0),
      abc(Opcode.CAPTURE,CaptureType.REF,1),
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,3), // 6 -> 10
      differingCapture ? abc(Opcode.NOP,0) : ad(Opcode.LOADN,1,20),
      ad(Opcode.NEWCLOSURE,2,0),
      abc(Opcode.CAPTURE,variant==="value capture"?CaptureType.VAL:CaptureType.REF,
        variant==="different cell"?7:1),
      abc(Opcode.MOVE,3,2),
      abc(Opcode.CALL,3,1,2), // original before value
      ad(Opcode.LOADN,1,99),
      abc(Opcode.MOVE,4,2),
      abc(Opcode.CALL,4,1,5), // same closure after write, including two nil slots
      abc(Opcode.RETURN,3,6),
    ],
  });
}

it.each(["same","different cell","value capture","poll"] as const)(
  "factors only identical fresh closure tail packets at the same join (%s)",variant=>{
    const {module}=decode(input(variant));
    const p=module.prototypes[module.mainProtoId]!;
    const q=joinCopiedReferenceClosures(p,module.prototypes);
    if(variant!=="same"){expect(q).toBe(p);return;}
    expect(q).not.toBe(p);
    expect(q.instructions.find(i=>i.pc===8)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:4});
    expect(q.instructions.find(i=>i.pc===7)).toMatchObject({opcode:Opcode.LOADN,d:20});
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU).each([
  {variant:"same", taken:"20\t99"},
  {variant:"different cell", taken:"-3\t-3"},
  {variant:"value capture", taken:"10\t10"},
] as const)("respects the chosen arm's capture and return arity in Luau ($variant)",({variant,taken})=>{
    const vm=process.env.LUVEX_NATIVE_LUAU!;
    const entry=proto({children:[input(variant)],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]});
    const result=decompile(compile(entry),{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    const dir=mkdtempSync(join(tmpdir(),"luvex-joined-reference-closure-"));
    try{
      const path=join(dir,"run.luau");
      writeFileSync(path,"local run=(function()\n"+result.source+
        "\nend)()\nfor _, flag in {false,true} do local v=table.pack(run(flag)); print(v.n,v[1],v[2],v[3],v[4],v[5]) end\n");
      expect(execFileSync(vm,[path],{encoding:"utf8",timeout:10000})).toBe(
        `5\t10\t99\tnil\t77\tnil\n5\t${taken}\tnil\t77\tnil\n`);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
