import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {restorePrivateReadHelpers} from "../src/reconstruct/PrivateReadHelpers.js";
function scenario(escape=false){
 const value=():Expression=>({kind:"binary",op:"and",left:ident("enabled"),
   right:{kind:"property",object:ident("flags"),name:"ready"}});
 const statements:Statement[]=[
  {kind:"local",names:["enabled"],values:[lit(false)]},
  {kind:"local",names:["flags"],values:[{kind:"table",fields:[{name:"ready",value:lit(true)}]}]},
  {kind:"function-decl",name:"peek",local:true,line:7,params:[],isVararg:false,
   body:block([{kind:"return",values:[value()]}])},
 ];
 if(escape)statements.push({kind:"expression-stmt",expression:{kind:"call",callee:ident("escape"),
   args:[ident("flags")],open:false}});
 for(const enabled of [false,true]){
  statements.push({kind:"assign",targets:[ident("enabled")],values:[lit(enabled)]},
   {kind:"expression-stmt",expression:{kind:"call",callee:ident("print"),args:[value()],open:false}});
 }
 return chunk(statements);
}
it("requires a physical source overlap and a private primitive record before adding the helper call",()=>{
 const ast=scenario(), unsafe=scenario(true);
 expect(restorePrivateReadHelpers(ast,new Set())).toBe(ast);
 expect(restorePrivateReadHelpers(unsafe,new Set([7]))).toBe(unsafe);
 expect(printLuau(restorePrivateReadHelpers(ast,new Set([7])),{}).match(/print\(\(peek\(\)\)\)/g)).toHaveLength(2);
});
const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)("executes private read helper and original expressions with identical Lua results",()=>{
 const d=mkdtempSync(join(tmpdir(),"luvex-private-reads-"));
 try{
  const ast=scenario(), candidate=restorePrivateReadHelpers(ast,new Set([7]));
  const file=join(d,"input.luau");
  const run=(s:string)=>{
   writeFileSync(file,s); return execFileSync(vm!,[file],{encoding:"utf8",timeout:5000});
  };
  expect(run(printLuau(candidate,{}))).toBe(run(printLuau(ast,{})));
 }finally{rmSync(d,{recursive:true,force:true});}
});
