import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {splitExternalDispatchEntries} from "../src/decode/SplitExternalDispatchEntries.js";
import {abc,ad,decode,Opcode,proto,sourceOf,strings} from "./helpers.ts";

function dispatch(poll=false) {
  const words:number[]=[];
  const labels=new Map<string,number>();
  const edges:Array<[number,Opcode,number,string]>=[];
  const label=(name:string)=>labels.set(name,words.length);
  const jump=(op:Opcode,a:number,to:string,aux?:number)=>{
    edges.push([words.length,op,a,to]);words.push(0);
    if(aux!==undefined)words.push(aux);
  };
  words.push(ad(Opcode.LOADN,4,0));
  jump(Opcode.JUMPIF,0,"alternate");
  label("reload");
  words.push(abc(Opcode.GETTABLEKS,5,2),0);
  if(poll)jump(Opcode.JUMPBACK,0,"field");
  label("field");
  words.push(abc(Opcode.GETTABLEKS,6,5),1);
  label("body");
  words.push(abc(Opcode.ADD,4,4,6));
  jump(Opcode.JUMPIFNOTLT,4,"done",3);
  jump(Opcode.JUMPIFNOT,1,"reload");
  jump(Opcode.JUMP,0,"field");
  label("alternate");
  words.push(abc(Opcode.GETTABLEKS,5,2),0);
  jump(Opcode.JUMPIF,1,"field");
  words.push(abc(Opcode.GETTABLEKS,6,5),1);
  jump(Opcode.JUMP,0,"body");
  label("done");words.push(abc(Opcode.RETURN,4,2));
  for(const [pc,op,a,to] of edges)words[pc]=ad(op,a,labels.get(to)!-pc-1);
  return proto({numParams:4,maxStackSize:7,constants:strings("record","amount"),instructions:words});
}

it("retains the ordered lookup effects for both entering and recurring through different dispatcher prefixes",()=>{
  const source=sourceOf(proto({children:[dispatch()],instructions:[
    ad(Opcode.NEWCLOSURE,0,0),abc(Opcode.RETURN,0,2),
  ]}));
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm){expect(source).toMatch(/(?:while|repeat) /);return;}
  const dir=mkdtempSync(join(tmpdir(),"luvex-dispatch-prefixes-"));
  try{
    const path=join(dir,"probe.luau");
    writeFileSync(path,`local f=assert(loadstring(${JSON.stringify(source)}))()
for _, start in {false,true} do
  for _, reuse in {false,true} do
    local hits={}
    local record=setmetatable({}, {__index=function(_,k) hits[#hits+1]=k; return 1 end})
    local root=setmetatable({}, {__index=function(_,k) hits[#hits+1]=k; return record end})
    local answer=f(start,reuse,root,3)
    print(answer,table.concat(hits,","))
  end
end`);
    expect(execFileSync(vm,[path],{encoding:"utf8",timeout:5000})).toBe(
      "3\trecord,amount,record,amount,record,amount\n3\trecord,amount,amount,amount\n".repeat(2));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("doesn't copy a prefix with an interrupt poll",()=>{
  const {module}=decode(dispatch(true));
  const before=module.prototypes[module.mainProtoId]!;
  expect(splitExternalDispatchEntries(before)).toBe(before);
});
