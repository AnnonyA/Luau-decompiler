import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {abc,ad,compile,Opcode,proto,strings} from "./helpers.ts";

const witness=(overlap=false)=>proto({numParams:5,maxStackSize:11,
  constants:strings("saved","side","other","first"),
  instructions:[
    abc(Opcode.NEWTABLE,5,2),0,
    ad(Opcode.LOADK,9,0),
    ad(Opcode.JUMPIFNOT,0,3), // 7
    abc(Opcode.SETTABLE,1,5,9),ad(Opcode.JUMP,0,2),abc(Opcode.NOP),
    abc(Opcode.SETTABLE,2,5,9),
    ad(Opcode.JUMPIFNOT,0,1), // 10
    ad(Opcode.LOADK,10,overlap?0:1),
    ad(Opcode.JUMPIFNOT,0,2), // 13
    abc(Opcode.MOVE,9,10),ad(Opcode.JUMP,0,1),
    ad(Opcode.LOADK,9,2),
    abc(Opcode.SETTABLE,4,5,9),
    ad(Opcode.LOADK,6,3),abc(Opcode.MOVE,7,3),abc(Opcode.CALL,7,1,0),
    abc(Opcode.SETLIST,5,6,0),1,abc(Opcode.RETURN,5,2),
  ],
});

const source=(overlap=false)=>{
  const result=decompile(compile(proto({children:[witness(overlap)],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]})),{opcodeEncoding:"official"});
  if(!result.ok)throw Error(result.error);
  expect(result.validation).toEqual([]);
  return result.source;
};

it("requires disjoint keys for fields staged after mutually exclusive writes",()=>{
  expect(source()).toMatch(/\{[^}]*saved\s*=[^}]*"first"/s);
  expect(source(true)).not.toMatch(/\{[^}]*saved\s*=[^}]*"first"/s);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("keeps both guarded keys, boxed identity, and open nil holes",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-branched-string-record-"));
  try{
    const file=join(dir,"run.luau");
    writeFileSync(file,"local run=(function()\n"+source()+"\nend)()\n"+`
for _, flag in {false,true} do
    local a,b={},{}
    local saved=if flag then a else b
    local n=0
    local t=run(flag,a,b,function()
        n+=1
        a,b={},{}
        return nil,33,nil,55
    end,77)
    print(t.saved==saved,t.saved==a,t.saved==b,t.side,t.other,t[1],t[2],t[3],t[4],t[5],n)
end
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000})).toBe(
      "true\tfalse\tfalse\tnil\t77\tfirst\tnil\t33\tnil\t55\t1\n"+
      "true\tfalse\tfalse\t77\tnil\tfirst\tnil\t33\tnil\t55\t1\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});
