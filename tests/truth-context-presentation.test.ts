import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {simplifyTruthContextPresentation} from "../src/reconstruct/TruthContextPresentation.js";

const call=(s:string):Expression=>({kind:"call",callee:ident(s),args:[],open:false});
const bool=(a:Expression):Expression=>({kind:"unary",op:"not",argument:{kind:"unary",op:"not",argument:a}});
const ret=(a:Expression):Statement=>({kind:"return",values:[a]});
const input=()=>chunk([
 {kind:"if",test:{kind:"binary",op:"and",left:bool(call("left")),right:bool(call("right"))},
  consequent:block([ret(lit("yes"))]),branches:[]},
 ret(bool(call("last"))),
]);

it("removes double-not only when a statement consumes truthiness instead of a value",()=>{
 const ast=input(),out=simplifyTruthContextPresentation(ast);
 expect(printLuau(out)).toContain("if left() and right() then");
 expect(printLuau(out)).toContain("return not not last()");
 expect(ast.body.statements).toHaveLength(2);
});

const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)("keeps the getter call order, false versus nil, and a value-level boolean",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-truth-context-")),file=join(dir,"test.luau");
 const run=(source:string)=>{
  writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(source)},"source"))
local a,b=nil,true
setfenv(f,setmetatable({left=function()print("left");return a,nil end,right=function()print("right");return b,nil end,
 last=function()print("last");return {},nil end},{__index=getfenv()}))
print(f())
a={};b=false;print(f())
b=true;print(f())`);
  return execFileSync(vm!,["-O2","--fflags=false",file],{encoding:"utf8",timeout:5000});
 };
 try{
  const source=input(),after=simplifyTruthContextPresentation(source);
  const expected=run(printLuau(source));
  expect(run(printLuau(after))).toBe(expected);
  expect(expected).toBe("left\nlast\ntrue\nleft\nright\nlast\ntrue\nleft\nright\nyes\n");
 }finally{rmSync(dir,{recursive:true,force:true});}
});
