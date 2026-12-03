import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type LocalDeclaration,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverPromiseRoleNames} from "../src/reconstruct/PromiseRoleNames.js";

const prop=(object:string,name:string):Expression=>({kind:"property",object:ident(object),name});
const call=(callee:Expression,...args:Expression[]):Expression=>({kind:"call",open:false,callee,args});
const declare=(name:string,value:Expression):LocalDeclaration=>({kind:"local",names:[name],values:[value]});
const make=(debug=false):LocalDeclaration=>({
  ...declare("parent",call(prop("Promise","new"),{kind:"function-expr",params:[],isVararg:false,
    body:block([{kind:"return",values:[lit("value")]}])})),
  ...(debug?{definition:{prototypeId:1,pc:5,register:2,debugName:"parent"}}:{}),
});
const fn=(name:string,body:Statement[]):Statement=>({
  kind:"function-decl",name,local:true,params:[],isVararg:false,body:block(body),
});
const fixture=(roles=true)=>{
  const good=make(),blocked=make(),recorded=make(true);
  const ast=chunk([
    declare("Promise",call(ident("require"),prop("script","Parent"))),
    declare("resolve",prop("Promise","resolve")),
    ...(roles?[declare("reject",prop("Promise","reject"))]:[]),
    fn("good",[good,{kind:"return",values:[ident("parent"),lit(null),ident("parent"),lit(null)]}]),
    fn("blocked",[declare("promise",{kind:"table",fields:[]}),blocked,{kind:"return",values:[ident("promise"),ident("parent")]}]),
    fn("recorded",[recorded,{kind:"return",values:[ident("parent")]}]),
    {kind:"return",values:[ident("good"),ident("blocked"),ident("recorded")]},
  ]);
  return {ast,good,blocked,recorded};
};

it("uses a proven Promise role without capturing a real name or overwriting debug spelling",()=>{
  const {ast,good,blocked,recorded}=fixture();
  const original=printLuau(ast);
  recoverPromiseRoleNames(ast,new Set());
  expect(good.names).toEqual(["promise"]);
  expect(blocked.names).toEqual(["parent"]);
  expect(recorded.names).toEqual(["parent"]);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const root=mkdtempSync(join(tmpdir(),"luvex-promise-role-"));
  try{
    const run=(code:string)=>{
      const file=join(root,"trace.luau");
      writeFileSync(file,`
local function init()
  local script = {Parent = {}}
  local function require(_)
    return {resolve = function() end, reject = function() end,
      new = function(f) return {label = f()} end}
  end
${code}
end
local good, blocked, recorded = init()
local t = table.pack(good())
local a, b = blocked()
print(t.n, t[1] == t[3], t[2], t[4], t[1].label, a ~= b, b.label, recorded().label)
`);
      return execFileSync(vm,["-O2",file],{encoding:"utf8",timeout:5000});
    };
    const expected=run(original);
    expect(expected.trim()).toBe("4\ttrue\tnil\tnil\tvalue\ttrue\tvalue\tvalue");
    expect(run(printLuau(ast))).toBe(expected);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("does not guess a result role from the constructor's name alone",()=>{
  const {ast,good}=fixture(false);
  recoverPromiseRoleNames(ast,new Set());
  expect(good.names).toEqual(["parent"]);
});
