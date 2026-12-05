import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {abc,ad,compile,Opcode,proto} from "./helpers.ts";

const mixed=proto({numParams:4,isVararg:true,instructions:[
  abc(Opcode.PREPVARARGS,4),
  abc(Opcode.NEWTABLE,4,1),0,
  ad(Opcode.JUMPIFNOT,0,2), // -> 6
  abc(Opcode.MOVE,5,1),
  ad(Opcode.JUMP,0,1), // -> 7
  abc(Opcode.MOVE,5,2),
  abc(Opcode.MOVE,6,3),
  abc(Opcode.CALL,6,1,2),
  abc(Opcode.SETTABLE,6,4,5),
  abc(Opcode.GETVARARGS,6,0),
  abc(Opcode.SETLIST,4,6,0),1,
  abc(Opcode.RETURN,4,2),
]});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps dynamic keyed writes and all open slots in one private constructor",()=>{
  const entry=proto({children:[mixed],instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2)]});
  const result=decompile(compile(entry),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  const dir=mkdtempSync(join(tmpdir(),"luvex-private-vararg-record-"));
  try{
    const script=join(dir,"run.luau");
    writeFileSync(script,"local run=(function()\n"+result.source+"\nend)()\n"+`
local function oracle(flag,a,b,tap,...)
   local k=if flag then a else b
   return {[k]=tap(), ...}
end
for _,fn in {oracle,run} do
  for i=1,4 do
    local key=if i==3 then 1 elseif i==4 then nil else "n"
    local calls=0
    local ok,value=pcall(fn,i~=2,key,"m",function() calls+=1;return 42 end,10,nil,30,nil)
    if ok then print(calls, value.n, value.m, table.unpack(value,1,4))
    else print(calls,ok) end
  end
end
`);
    const stdout=execFileSync(process.env.LUVEX_NATIVE_LUAU!,[script],{encoding:"utf8",timeout:10000});
    const lines=stdout.trimEnd().split("\n");
    expect(lines.slice(0,4)).toEqual(lines.slice(4));
    expect(lines.slice(0,4)).toEqual([
      "1\t42\tnil\t10\tnil\t30\tnil",
      "1\tnil\t42\t10\tnil\t30\tnil",
      "1\tnil\tnil\t10\tnil\t30\tnil",
      "1\tfalse",
    ]);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
