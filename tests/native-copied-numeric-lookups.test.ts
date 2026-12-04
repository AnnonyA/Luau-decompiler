import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {joinCopiedNumericCallBody} from "../src/decode/LoopEntryGuards.js";
import {encodeE} from "../src/decode/Opcode.js";
import {abc,ad,compile,decode,Opcode,proto} from "./helpers.ts";

const input=(variant:"same"|"different index"|"poll")=>proto({numParams:2,maxStackSize:9,instructions:[
  ad(Opcode.LOADN,2,3),ad(Opcode.LOADN,3,1),ad(Opcode.LOADN,4,1),
  ad(Opcode.FORNPREP,2,8), // -> 12
  ad(Opcode.JUMPIF,0,3), // -> 8
  abc(Opcode.GETTABLE,5,1,4),abc(Opcode.LENGTH,6,5),
  variant==="poll"?encodeE(Opcode.JUMPX,2):ad(Opcode.JUMP,0,2), // -> 10
  abc(Opcode.GETTABLE,5,1,variant==="different index"?3:4),abc(Opcode.LENGTH,6,5),
  abc(Opcode.MOVE,7,6),ad(Opcode.FORNLOOP,2,-4), // -> 8
  abc(Opcode.RETURN,7,2),
]});

it.each(["same","different index","poll"] as const)(
  "threads a numeric entry only with the same ordered lookup and length packet (%s)",variant=>{
    const {module}=decode(input(variant));
    const p=module.prototypes[module.mainProtoId]!,out=joinCopiedNumericCallBody(p);
    if(variant!=="same"){expect(out).toBe(p);return;}
    expect(out.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP,jumpTarget:8});
    expect(out.instructions.find(i=>i.pc===11)).toMatchObject({opcode:Opcode.FORNLOOP,a:2,jumpTarget:8});
  });

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("runs __index and __len once and in order on both native routes",()=>{
  const image=compile(proto({children:[input("same")],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]}));
  const result=decompile(image,{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  const dir=mkdtempSync(join(tmpdir(),"luvex-copy-numeric-lookup-"));
  try{
    const path=join(dir,"run.luau");
    writeFileSync(path,"local run=(function()\n"+result.source+"\nend)()\n"+`
for _, flag in {false,true} do
    local events={}
    local obj=setmetatable({}, {__index=function(_,i)
        events[#events+1]="get"..i
        return setmetatable({}, {__len=function()
            events[#events+1]="len"..i
            return 10*i+3
        end})
    end})
    print(run(flag,obj),table.concat(events,","))
end
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[path],{encoding:"utf8",timeout:10000})).toBe(
      "33\tget1,len1,get2,len2,get3,len3\n33\tget1,len1,get2,len2,get3,len3\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
