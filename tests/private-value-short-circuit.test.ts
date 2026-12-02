import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverPrivateValueShortCircuit} from "../src/reconstruct/PrivateValueShortCircuit.js";

const call=(name:string):Expression=>({kind:"call",callee:ident(name),args:[],open:true});
const store=(name:string,e:Expression):Statement=>({kind:"assign",targets:[ident(name)],values:[e]});
const ret=(name:string):Statement=>({kind:"return",values:[ident(name)]});
const branch=(name:string,then:Statement[]):Statement=>({kind:"if",test:ident(name),branches:[],consequent:block(then)});
const make=(unsafe=false)=>chunk([
 {kind:"local",names:["result"],values:[call("seed")]},
 branch("result",[ret("result")]),
 branch("enabled",[
  store("result",call("query")),
  branch("result",[store("result",unsafe?ident("result"):call("finish")),ret("result")]),
  ret("result"),
 ]),
 store("result",lit(false)),ret("result"),
]);

it("shares neither a cell read nor a zero/multiple-result call across a private value gate",()=>{
  const first=make(),output=recoverPrivateValueShortCircuit(first);
  expect(output.body.statements).toHaveLength(1);
  expect(printLuau(output)).toContain("seed() or (if enabled then query() and finish() else false)");
  const split=chunk([{kind:"local",names:["result"],values:[]},store("result",call("seed")),...first.body.statements.slice(1)]);
  expect(printLuau(recoverPrivateValueShortCircuit(split))).toBe(printLuau(output));
  const observe=make(true);
  expect(recoverPrivateValueShortCircuit(observe)).toBe(observe);
});

const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)("retains exact nil and false results, callback order, and scalar width",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-private-value-")),file=join(dir,"test.luau");
  const input=make(),rebuilt=recoverPrivateValueShortCircuit(input);
  const check=(c:string)=>{
    writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(c)}, "subject"))
local first,second,third=nil,nil,nil
local env={enabled=true,seed=function()print("seed");return first,nil end,query=function()print("query");return second,7,nil end,
  finish=function()print("finish");return third,9,nil end}
setfenv(f,setmetatable(env,{__index=getfenv()}))
local function sample()local t=table.pack(f());print("result",t.n,t[1])end
sample()
second=false;sample()
second=true;third=nil;sample()
env.enabled=false;sample()
first="sentinel";sample()`);
    return execFileSync(vm!,["-O2","--fflags=false",file],{encoding:"utf8",timeout:5000});
  };
  try{
    const before=check(printLuau(input));
    expect(check(printLuau(rebuilt))).toBe(before);
    expect(before).toContain("query\nresult\t1\tfalse");
    expect(before).toContain("finish\nresult\t1\tnil");
    expect(before).toMatch(/seed\nresult\t1\tsentinel\n$/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
