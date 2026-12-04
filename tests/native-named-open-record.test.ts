import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {abc,ad,compile,Opcode,proto,strings} from "./helpers.ts";

const record=(observe:boolean)=>proto({numParams:5,maxStackSize:11,
  constants:strings("saved","missing","first"),
  instructions:[
    abc(Opcode.NEWTABLE,5,2),0,
    ad(Opcode.JUMPIFNOT,0,1), // 4
    abc(Opcode.MOVE,9,1),
    ad(Opcode.JUMPIFNOT,0,2), // 7
    abc(Opcode.MOVE,8,9),
    ad(Opcode.JUMP,0,1), // 8
    abc(Opcode.MOVE,8,2),
    abc(Opcode.SETTABLEKS,8,5),0,
    abc(Opcode.LOADNIL,8),
    abc(Opcode.SETTABLEKS,8,5),1,
    observe?abc(Opcode.MOVE,8,4):abc(Opcode.NOP),
    observe?abc(Opcode.MOVE,9,5):abc(Opcode.NOP),
    observe?abc(Opcode.CALL,8,2,1):abc(Opcode.NOP),
    ad(Opcode.LOADK,6,2),
    abc(Opcode.MOVE,7,3),
    abc(Opcode.CALL,7,1,observe?2:0),
    abc(Opcode.SETLIST,5,6,observe?3:0),1,
    ad(Opcode.JUMPIF,0,1),
    abc(Opcode.RETURN,5,2),
    abc(Opcode.RETURN,5,2),
  ],
});

const image=(observe:boolean)=>compile(proto({children:[record(observe)],instructions:[
  ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
]}));

const rebuild=(observe:boolean)=>{
  const q=decompile(image(observe),{opcodeEncoding:"official"});
  if(!q.ok)throw Error(q.error);
  expect(q.validation).toEqual([]);
  return q.source;
};

it("carries static keys across correlated branches into the original open list",()=>{
  expect(rebuild(false)).toMatch(/\{[^}]*saved\s*=[^}]*"first"[^}]*\w+\(\)/s);
  expect(rebuild(true)).not.toMatch(/\{[^}]*saved\s*=[^}]*"first"[^}]*\w+\(\)/s);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)("preserves identity, nil holes and the field snapshot before the tail call",()=>{
  const d=mkdtempSync(join(tmpdir(),"luvex-named-open-record-"));
  try{
    const file=join(d,"check.luau");
    writeFileSync(file,"local pack=(function()\n"+rebuild(false)+"\nend)()\n"+
      "local observe=(function()\n"+rebuild(true)+"\nend)()\n"+`
for _,flag in {true,false} do
  local a,b={},{}
  local old=if flag then a else b
  local calls=0
  local t=pack(flag,a,b,function()
    calls+=1
    a,b={},{}
    return nil,7,nil,9
  end)
  print(t.saved==old,t.saved==a,t.saved==b,t.missing,t[1],t[2],t[3],t[4],t[5],calls)
  local alias
  local y=observe(flag,a,b,function()
    assert(alias)
    return "tail","not used"
  end,function(tbl)
    alias=tbl
    assert(tbl.saved==(if flag then a else b) and tbl[1]==nil)
    tbl.marker="kept"
  end)
  print(y==alias,y.marker,y[1],y[2],y[3])
end
`);
    expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[file],{encoding:"utf8",timeout:5000})).toBe(
      ("true\tfalse\tfalse\tnil\tfirst\tnil\t7\tnil\t9\t1\ntrue\tkept\tfirst\ttail\tnil\n").repeat(2));
  }finally{rmSync(d,{recursive:true,force:true});}
});
