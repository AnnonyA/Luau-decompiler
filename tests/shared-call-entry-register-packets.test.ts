import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {collapseCorrelatedMoveArms} from "../src/decode/CorrelatedMoveArms.js";
import {stagePrivateLoopEntryPackets} from "../src/decode/PrivateLoopEntryPackets.js";
import {shareCopiedCallResultGuards} from "../src/decode/SharedCallResultGuard.js";
import {abc,ad,compile,decode,Opcode,proto} from "./helpers.ts";

it.each(["same","opposite test","poll"] as const)(
  "rejoins fixed call guards only with the same resolved exits (%s)",variant=>{
    const {module}=decode(proto({numParams:2,instructions:[
      abc(Opcode.MOVE,2,0),abc(Opcode.MOVE,3,1),abc(Opcode.CALL,2,2,2),
      ad(Opcode.JUMPIFNOT,2,5), // -> 9
      abc(Opcode.MOVE,2,0),abc(Opcode.MOVE,3,1),abc(Opcode.CALL,2,2,2),
      ad(variant==="opposite test"?Opcode.JUMPIF:Opcode.JUMPIFNOT,2,1),
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,-5), // -> 4
      abc(Opcode.RETURN,0,1),
    ]}));
    const p=module.prototypes[module.mainProtoId]!,q=shareCopiedCallResultGuards(p);
    if(variant!=="same"){expect(q).toBe(p);return;}
    expect(q.instructions.find(i=>i.pc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:6});
  });

it.each(["same","different guard","different source"] as const)(
  "proves the scratch source only on feasible incoming edges (%s)",variant=>{
    const {module}=decode(proto({numParams:3,instructions:[
      ad(Opcode.JUMPIFNOT,0,1), // -> 2
      abc(Opcode.MOVE,4,variant==="different source"?2:1),
      ad(Opcode.JUMPIFNOT,variant==="different guard"?2:0,2), // -> 5
      abc(Opcode.MOVE,5,4),
      ad(Opcode.JUMP,0,1), // -> 6
      abc(Opcode.MOVE,5,1),
      abc(Opcode.RETURN,5,2),
    ]}));
    const p=module.prototypes[module.mainProtoId]!,q=collapseCorrelatedMoveArms(p);
    if(variant!=="same"){expect(q).toBe(p);return;}
    expect(q.instructions.find(i=>i.pc===2)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:5});
  });

function latch(variant:"same"|"fallthrough"|"poll"|"foreign operation", runtimeIndex=false) {
  return proto({numParams:runtimeIndex?3:2,constants:[{kind:"number",value:1}],instructions:[
    runtimeIndex?abc(Opcode.NOP,0):ad(Opcode.LOADN,2,1),
    ad(Opcode.JUMPIF,0,3), // -> 5
    abc(Opcode.MOVE,5,2),
    variant==="fallthrough"?abc(Opcode.MOVE,5,2):
      ad(variant==="poll"?Opcode.JUMPBACK:Opcode.JUMP,0,0), // -> 4
    variant==="foreign operation"?abc(Opcode.GETTABLE,2,1,2):abc(Opcode.ADDK,2,2,0),
    abc(Opcode.GETTABLE,3,1,2),
    ad(Opcode.JUMPIFNOT,3,1), // -> 8
    ad(Opcode.JUMPBACK,0,-4), // -> 4
    abc(Opcode.RETURN,2,2),
  ]});
}

it.each(["same","fallthrough","poll","foreign operation"] as const)(
  "stages only the outside register packet and retains the real poll (%s)",variant=>{
    const {module}=decode(latch(variant));
    const p=module.prototypes[module.mainProtoId]!,q=stagePrivateLoopEntryPackets(p);
    if(variant==="poll"||variant==="foreign operation"){expect(q).toBe(p);return;}
    expect(q).not.toBe(p);
    expect(q.instructions.filter(i=>i.opcode===Opcode.ADDK)).toHaveLength(2);
    expect(q.instructions.filter(i=>i.opcode===Opcode.JUMPBACK)).toHaveLength(1);
    const entry=q.instructions.find(i=>i.opcode===Opcode.JUMP&&i.jumpTarget!>=p.code.length);
    expect(q.instructions.find(i=>i.pc===entry?.jumpTarget)).toMatchObject({opcode:Opcode.ADDK,a:2,b:2});
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)(
  "preserves ordered effectful lookups and increments with either outer entry",()=>{
    const inner=latch("fallthrough",true), {module}=decode(inner);
    const p=module.prototypes[module.mainProtoId]!;
    const q=stagePrivateLoopEntryPackets(p);
    expect(q).not.toBe(p);
    const image=compile(proto({children:[{...inner,instructions:[...q.code]}],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
    ]}));
    const result=decompile(image,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    const dir=mkdtempSync(join(tmpdir(),"luvex-private-entry-packet-"));
    try {
      const filename=join(dir,"run.luau");
      const harness=`
local oracle=function(flag,map,n)
    if not flag then n+=1 end
    while map[n] do n+=1 end
    return n
end
for _,fn in {oracle, run} do
    for _,flag in {false,true} do
        local visits={}
        local mt={}
        mt.__add=function(a,b) visits[#visits+1]="a"..a.n; return setmetatable({n=a.n+b},mt) end
        local map=setmetatable({}, {__index=function(_, key)
            visits[#visits+1]="r"..key.n
            return key.n<3
        end})
        local result=fn(flag,map,setmetatable({n=1},mt))
        print(result.n, table.concat(visits,","))
    end
end
`;
      writeFileSync(filename,"local run=(function()\n"+result.source+"\nend)()\n"+harness);
      expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[filename],{encoding:"utf8",timeout:10000}))
        .toBe("3\ta1,r2,a2,r3\n3\tr1,a1,r2,a2,r3\n3\ta1,r2,a2,r3\n3\tr1,a1,r2,a2,r3\n");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
