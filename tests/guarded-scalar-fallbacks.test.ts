import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,type Expression,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverGuardedScalarFallbacks} from "../src/reconstruct/GuardedScalarFallbacks.js";

const call=(name:string):Expression=>({kind:"call",callee:ident(name),args:[],open:true});
const fallback=(name:string):Expression=>({kind:"property",object:ident(name),name:"site"});
const loc=(name:string,value:Expression):Statement=>({kind:"local",names:[name],values:[value]});
const ret=(value:Expression):Statement=>({kind:"return",values:[value]});
const sample=(different=false)=>chunk([
 loc("root",call("make")),loc("other",call("different")),
 {kind:"if",test:ident("enabled"),branches:[],consequent:block([
  loc("status",call("query")),
  ret({kind:"if-expr",test:ident("status"),consequent:call("winner"),alternate:fallback("root"),branches:[]}),
 ])},
 ret(fallback(different?"other":"root")),
]);

it("uses a common fallback only when it resolves to the same cell",()=>{
 const input=sample(),checked=recoverGuardedScalarFallbacks(input);
 expect(printLuau(checked)).toContain("if enabled and query() then");
 expect(printLuau(checked)).toContain("return (winner())");
 const control=sample(true);
 expect(recoverGuardedScalarFallbacks(control)).toBe(control);
});

const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)("preserves short-circuit getter order and the single result of a successful guard",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-guarded-fallbacks-")),file=join(dir,"test.luau");
 const run=(src:string)=>{
  writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(src)},"subject"))
local query=nil
local function make(label)return setmetatable({}, {__index=function(_,key)print("read",label,key);return false end})end
local cfg={enabled=false,make=function()return make("same")end,different=function()return make("different")end,
 query=function()print("query");return query,nil end,winner=function()print("chosen");return nil,7,nil end}
setfenv(f,setmetatable(cfg,{__index=getfenv()}))
local function one()local t=table.pack(f());print("result",t.n,t[1])end
one()
cfg.enabled=true;one()
query=true;one()`);
  return execFileSync(vm!,["-O2","--fflags=false",file],{encoding:"utf8",timeout:5000});
 };
 try{
  const input=sample(),output=recoverGuardedScalarFallbacks(input),before=run(printLuau(input));
  expect(run(printLuau(output))).toBe(before);
  expect(before).toBe("read\tsame\tsite\nresult\t1\tfalse\nquery\nread\tsame\tsite\nresult\t1\tfalse\nquery\nchosen\nresult\t1\tnil\n");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
