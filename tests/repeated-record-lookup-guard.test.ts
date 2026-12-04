import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareRepeatedLookupGuards} from "../src/decode/RepeatedLookupGuards.js";
import {abc,ad,compile,decode,Opcode,proto,strings} from "./helpers.ts";

import {decompile} from "../src/decompile.js";

const packet=(variant:"same"|"different lookup"|"different guard", fixedTail=false)=>proto({
  maxStackSize:10,numParams:2,isVararg:true,constants:strings("n","select","#","other"),
  instructions:[
    abc(Opcode.PREPVARARGS,2,0,0),
    abc(Opcode.NEWTABLE,2,1,0),0,
    ad(Opcode.LOADK,4,0),
    ad(Opcode.JUMPIFNOT,0,2),
    abc(Opcode.GETGLOBAL,9,0,0),1,
    ad(Opcode.JUMPIFNOT,variant==="different guard"?1:0,2),
    abc(Opcode.MOVE,5,9,0),
    ad(Opcode.JUMP,0,2),
    abc(Opcode.GETGLOBAL,5,0,0),variant==="different lookup"?3:1,
    ad(Opcode.LOADK,6,2),
    abc(Opcode.GETVARARGS,7,0,0),
    abc(Opcode.CALL,5,0,2),
    abc(Opcode.SETTABLE,5,2,4),
    abc(Opcode.GETVARARGS,3,fixedTail?5:0,0),
    abc(Opcode.SETLIST,2,3,fixedTail?5:0),1,
    abc(Opcode.RETURN,2,2,0),
  ],
});

it.each(["same","different lookup","different guard"] as const)(
  "shares only complete equivalent native vararg-record lookups (%s)", variant=>{
    const input=decode(packet(variant)).module.prototypes[0]!;
    const output=shareRepeatedLookupGuards(input);
    if(variant!=="same"){
      expect(output).toBe(input);
      return;
    }
    expect(output).not.toBe(input);
    expect(output.instructions.find(i=>i.pc===4)).toMatchObject({opcode:Opcode.JUMP, jumpTarget:10});
    expect(output.instructions.find(i=>i.pc===14)).toMatchObject({opcode:Opcode.CALL,b:0,c:2});
    expect(output.instructions.find(i=>i.pc===17)).toMatchObject({opcode:Opcode.SETLIST,c:0});
  });

it.each(["same","different lookup"] as const)(
  "preserves the native lookup count and packed nil holes (%s)", variant=>{
    // The implementation must not merge the open non-equivalent packet
    // (tested above); use the fixed-tail control to exercise both different
    // observable lookup effects end-to-end independently of open lowering.
    const bytes=compile(proto({children:[packet(variant,variant==="different lookup")],instructions:[
      ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0),
    ]}));
    const output=decompile(bytes);
    if(!output.ok)throw Error(output.error);
    expect(output.validation).toEqual([]);
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-shared-lookup-"));
    try {
      const file=join(dir,"check.luau");
      writeFileSync(file,`
local count=select
local reads={}
local env=setmetatable({}, {__index=function(_, key)
  table.insert(reads,key)
  assert(key=="select" or key=="other")
  return function(selector,...)
    assert(selector=="#")
    return count("#", ...) + (if key=="other" then 100 else 0)
  end
end})
local make=setfenv(assert(loadstring(${JSON.stringify(output.source)})),env)
local build=make()
for _,flag in {true,false} do
  local box=build(flag,false,1,nil,3,nil)
  local n= if not flag and ${variant==="different lookup"} then 104 else 4
  assert(box.n==n and box[1]==1 and box[2]==nil and box[3]==3 and box[4]==nil)
  print(box.n,box[1],box[2],box[3],box[4])
end
print(table.concat(reads,","))
`);
      const suffix=variant==="same"?"4\t1\tnil\t3\tnil\nselect,select\n"
        :"104\t1\tnil\t3\tnil\nselect,other\n";
      expect(execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000}))
        .toBe("4\t1\tnil\t3\tnil\n"+suffix);
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
);
