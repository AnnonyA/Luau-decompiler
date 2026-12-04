import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {decode,proto,Opcode,abc,ad,strings} from "./helpers.ts";
import {recoverLegacyConcatHandoffs} from "../src/reconstruct/LegacyConcatHandoffs.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {validateAst} from "../src/ast/AstValidator.ts";

function candidate(opts:{version?:number;secondRead?:boolean;grow?:boolean;wrongOrder?:boolean}={}){
  const native = decode(proto({constants:strings("write","label"),instructions:[
    abc(Opcode.GETGLOBAL,0,0,0),0,
    ad(Opcode.LOADK,1,1),
    abc(Opcode.CONCAT,2,3,4),
    abc(Opcode.CALL,0,3,1),
    abc(Opcode.RETURN,0,1,0),
  ]})).module;
  native.version=opts.version??5;
  const cat=(left:Expression,right:Expression):Expression=>({kind:"binary",op:"..",left,right});
  const arg=cat(lit("prefix"),cat(cat(ident("growing"),lit("suffix")),lit("tail")));
  const call:Statement={kind:"expression-stmt",expression:{kind:"call",callee:ident("write"),
    args:[opts.secondRead?ident("rename"):lit("label"),arg],open:false,
    evaluation:{ownerProtoId:0,pc:4,operandPcs:opts.wrongOrder?[2,0,3]:[0,2,3]}}};
  const repeat:Statement={kind:"repeat",body:block([call]),test:lit(true)};
  const loop:Statement={kind:"numeric-for",name:"n",start:lit(1),stop:lit(3),body:block([repeat,
    {kind:"compound-assign",op:"..",target:ident("growing"),value:opts.grow===false?lit("x"):ident("growing")},
  ])};
  const original=chunk([{kind:"local",names:["growing"],values:[ident("initial")]},loop]);
  const out=recoverLegacyConcatHandoffs(original,native);
  return out;
}
it.each([4,5,14])("stages the same scalar concat and fixed arity on bytecode v%s",version=>{
  const out=candidate({version});
  expect(validateAst(out)).toEqual([]);
  expect(printLuau(out)).toContain('local consume = write\n            local text');
  expect(printLuau(out)).toContain('consume("label", text)');
});
it.each([{version:3},{wrongOrder:true},{secondRead:true},{grow:false}])("does not stage an unproved legacy handoff: %o",options=>{
  expect(printLuau(candidate(options))).not.toContain("local consume");
});

it.runIf(!!process.env.LUVEX_NATIVE_LUAU)("reads the callee before a concat metamethod rebinds it",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-concat-handoff-"));
  try {
    const run=(candidateSource:string)=>{
      const test=join(dir,"concat.luau");
      writeFileSync(test,`
local f=assert(loadstring(${JSON.stringify(candidateSource)}))
local calls={}
local env=setmetatable({}, {
    __index=function(_,key)
        if key=="write" then
            table.insert(calls,"lookup")
            return function(label,value) table.insert(calls,"old:"..label..":"..value) end
        end
    end,
})
env.initial=setmetatable({}, {__concat=function(_,rhs)
    table.insert(calls,"concat")
    rawset(env,"write",function(label,value) table.insert(calls,"new:"..label..":"..value) end)
    return "x"..(if type(rhs)=="string" then rhs else "x")
end})
setfenv(f,env)
f()
print(table.concat(calls,"|"))
`);
      return execFileSync(process.env.LUVEX_NATIVE_LUAU!,["-O2",test],{encoding:"utf8",timeout:5000});
    };
    const before=run(printLuau(candidate({version:3})));
    expect(before).toContain("lookup|concat|old:label:");
    expect(run(printLuau(candidate()))).toBe(before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
