import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {abc,ad,Opcode,proto,sourceOf,strings} from "./helpers.ts";

function chunk(deadAlias:boolean){
  const worker=proto({numParams:3,maxStackSize:5,
    constants:strings("old","copied","after"),
    instructions:[
      abc(Opcode.GETTABLEKS,3,1,0),0,
      abc(Opcode.MOVE,4,3,0),
      abc(Opcode.SETTABLEKS,3,1,0),1,
      ad(Opcode.JUMPIFNOT,0,5),
      ad(Opcode.JUMPIFNOT,2,2),
      ad(Opcode.LOADN,3,4),
      ad(Opcode.JUMP,0,0),
      abc(Opcode.SETTABLEKS,3,1,0),2,
      ...(deadAlias?[ad(Opcode.LOADN,4,9)]:[]),
      abc(Opcode.RETURN,4,2,0),
    ]});
  return proto({maxStackSize:2,children:[worker],
    instructions:[ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2,0)]});
}

it.each([false,true])("only snapshots a live copy across a dead owner's branch write (dead alias %s)",dead=>{
  const source=sourceOf(chunk(dead));
  if(dead)expect(source).not.toContain("snapshot");
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-dead-owner-"));
  try{
    const path=join(dir,"roundtrip.luau");
    writeFileSync(path,`
local f=assert(loadstring(${JSON.stringify(source)}))()
local obs={}
local t=setmetatable({},{
    __index=function(_,key) obs[#obs+1]="read:"..key return true end,
    __newindex=function(_,key,value) obs[#obs+1]="write:"..key..":"..tostring(value) end,
})
local a,b,c=f(true,t,true),f(true,t,false),f(false,t,true)
assert(a==${dead?9:"true"} and b==${dead?9:"true"} and c==${dead?9:"true"})
assert(table.concat(obs,",")=="read:old,write:copied:true,write:after:4,read:old,write:copied:true,write:after:true,read:old,write:copied:true")
print("verified")
`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:6000}).trim()).toBe("verified");
  }finally{rmSync(dir,{force:true,recursive:true});}
});
