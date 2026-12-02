import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {recoverBooleanDecisionTrees} from "../src/reconstruct/BooleanDecisionTrees.js";
import {printLuau} from "../src/print/LuauPrinter.js";

const vm=process.env.LUVEX_NATIVE_LUAU;
const call=(name:string,...args:Expression[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const write=(value:Expression,name="out"):Statement=>({kind:"assign",targets:[ident(name)],values:[value]});
const cmp=(a:Expression,b:Expression):Expression=>({kind:"binary",op:"<",left:a,right:b});
const guard=(test:Expression,...body:Statement[]):Statement=>({kind:"if",test,consequent:block(body),branches:[]});
const start:Statement={kind:"local",names:["out"],values:[lit(false)]};
const finish:Statement={kind:"return",values:[ident("out")]};

it("reconstructs a private nested truth cell without changing non-boolean guards or comparison order",()=>{
  const src=chunk([start,guard(cmp(ident("a"),ident("b")),write(lit(false)),
    guard(call("flag"),write(cmp(ident("b"),ident("c"))))),finish]);
  expect(printLuau(recoverBooleanDecisionTrees(src))).toBe("return a < b and not not flag() and b < c\n");
});
it("preserves different locals, observed values, and effects before the next decision",()=>{
  const readsPrevious=chunk([start,guard(call("inspect",ident("out")),write(lit(true))),finish]);
  const otherWrite=chunk([start,guard(call("flag"),write(lit(false),"other"),write(lit(true))),finish]);
  const priorEffect=chunk([start,guard(call("flag"),write(cmp(ident("a"),ident("b"))),
    guard(call("flag"),write(lit(true)))),finish]);
  for(const ast of [readsPrevious,otherWrite,priorEffect])expect(recoverBooleanDecisionTrees(ast)).toBe(ast);
});
it.skipIf(!vm)("preserves short-circuit order, comparison metamethods, NaN, nil and return arity on the native VM",()=>{
  const ast=chunk([start,guard(cmp(ident("left"),ident("right")),write(lit(false)),
    guard(call("check",ident("flag")),write(cmp(ident("right"),ident("limit"))))),finish]);
  const run=(code:string)=>{
    const file=join(dir,"run.luau");
    writeFileSync(file,[
      'local run = assert(loadstring('+JSON.stringify(code)+'))',
      'local meta = {__lt=function(a,b) print("compare", a.x, b.x); return a.x < b.x end}',
      'local function operand(x) return setmetatable({x=x},meta) end',
      'local function check(value) print("check", tostring(value)); return value, nil end',
      'for _, row in ipairs({{1,2,4,"truthy"},{3,2,4,true},{0/0,2,4,true},{1,2,0,false},{1,2,0},{1,2,0,true}}) do',
      '  setfenv(run,setmetatable({left=operand(row[1]),right=operand(row[2]),limit=operand(row[3]),flag=row[4],check=check},{__index=getfenv()}))',
      '  local result=table.pack(run()); print(result.n, type(result[1]), result[1])',
      'end',
    ].join("\n"));
    return execFileSync(vm!,["--fflags=false",file],{encoding:"utf8",timeout:5000});
  };
  const dir=mkdtempSync(join(tmpdir(),"luvex-boolean-tree-"));
  try{expect(run(printLuau(recoverBooleanDecisionTrees(ast)))).toBe(run(printLuau(ast)));}
  finally{rmSync(dir,{recursive:true,force:true});}
});
