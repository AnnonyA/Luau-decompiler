import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.js";
import {recoverSharedSameOriginArms} from "../src/ast/SharedSameOriginArms.js";
import {printLuau} from "../src/print/LuauPrinter.js";

function call(name:string,args:Expression[],pc:number):Expression{
  return {kind:"call",callee:ident(name),args,open:false,evaluation:{ownerProtoId:1,pc,operandPcs:[]}};
}
function specimen(secondPc=21,secondKey="ctx"){
  function arm(name:string,pc:number,key:string){
    const statements:Statement[]=[
      {kind:"local",names:[name],values:[call("step",[ident(key)],pc)],definition:{prototypeId:1,pc:21,register:4}},
      {kind:"expression-stmt",expression:call("mark",[ident(name)],22)},
    ];
    return block(statements);
  }
  return chunk([{kind:"if",test:call("first",[],10),consequent:arm("lhs",21,"ctx"),
    branches:[{test:call("second",[],14),body:arm("rhs",secondPc,secondKey)}],
    alternate:block([{kind:"expression-stmt",expression:call("mark",[lit("none")],25)}])}]);
}
it("requires the same bytecode effect and resolved references before pairing local names",()=>{
  const exact=recoverSharedSameOriginArms(specimen());
  expect(printLuau(exact,{})).toContain("if first() or second() then");
  expect(printLuau(exact,{}).match(/step\(ctx\)/g)).toHaveLength(1);
  for(const bad of [specimen(300),specimen(21,"other")]){
    expect(recoverSharedSameOriginArms(bad)).toBe(bad);
  }
});
const vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!vm)("executes the same ordered effects and adjusts the same nil result in both arms",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-exact-arm-"));
  try{
    const sample=specimen(), moved=recoverSharedSameOriginArms(sample), file=join(dir,"run.luau");
    for(const a of [true,false])for(const b of [true,false]){
      const host='local ctx=5\nlocal function first() print("a");return '+a+' end\nlocal function second() print("b");return '+b+' end\n'+
        'local function step(n) print("step",n);return nil,n end\nlocal function mark(...) print("mark",select("#",...),...) end\n';
      const run=(s:string)=>{
        writeFileSync(file,host+s);
        return execFileSync(vm!,[file],{encoding:"utf8",timeout:5000});
      };
      expect(run(printLuau(moved,{}))).toBe(run(printLuau(sample,{})));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
