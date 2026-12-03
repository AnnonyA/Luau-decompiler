import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {printLuau} from "../src/print/LuauPrinter.js";
import {recoverTerminalFallbackLadders} from "../src/reconstruct/TerminalFallbackLadders.js";

const call=(name:string,args:Expression[]=[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const step=(name:string,args:Expression[]=[]):Statement=>({kind:"expression-stmt",expression:call(name,args)});
const site=(variant:"valid"|"nil"|"falls"|"nonempty"|"after")=>chunk([
  {kind:"function-decl",name:"runner",local:true,params:["p","q","r","mark"],isVararg:false,body:block([
    {kind:"if",test:call("p"),branches:[],consequent:block([
      {kind:"if",test:call("q"),consequent:block(variant==="nonempty"?[step("mark",[lit("inside")])]:[]),
        branches:[{test:call("r"),body:block([
          step("mark",[lit("accept")]),
          ...(variant==="falls"?[]:[{kind:"return" as const,values:variant==="nil"?[lit(null)]:[]}]),
        ])}],alternate:block([step("mark",[lit("else")]),{kind:"return",values:[]}])},
    ])},
    step("mark",[lit("reject")]),
    ...(variant==="after"?[step("mark",[lit("after")])]:[]),
  ])},
  {kind:"return",values:[ident("runner")]},
]);

it("joins only a complete terminal fallback and preserves eight native traces",()=>{
  const ast=site("valid"),original=printLuau(ast),rewritten=printLuau(recoverTerminalFallbackLadders(ast));
  expect(rewritten).toContain("if not p() or q() then");
  expect(rewritten.match(/mark\("reject"\)/g)).toHaveLength(1);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-terminal-fallback-"));
  try{
    const path=join(dir,"trace.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local run=assert(loadstring(${JSON.stringify(source)}))()
for i=0,7 do
    local trace={}
    local function probe(name, bit)
        return function()
            table.insert(trace,name)
            return bit32.band(i,bit)~=0
        end
    end
    local answers=table.pack(run(probe("p",1),probe("q",2),probe("r",4),function(label)
        table.insert(trace,label)
        return "ignored",nil
    end))
    assert(answers.n==0)
    print(table.concat(trace,","))
end
`);
      return execFileSync(vm,["-O2",path],{encoding:"utf8",timeout:6000});
    };
    expect(run(rewritten)).toBe(run(original));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.each(["nil","falls","nonempty","after"] as const)("does not move a fallback or a nonempty return (%s)",v=>{
  const ast=site(v),original=printLuau(ast);
  expect(printLuau(recoverTerminalFallbackLadders(ast))).toBe(original);
});
