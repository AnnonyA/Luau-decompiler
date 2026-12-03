import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";
import {recoverComponentLiteralNames} from "../src/reconstruct/ComponentLiteralNames.js";
import type {Chunk,Expression,Statement} from "../src/ast/Ast.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-component-literal-names/"+name,import.meta.url));
it("pins both source and compiler-produced bytes",()=>{
  for(const entry of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=entry.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("uses retained component labels without changing bindings in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g1")){
    expect(result.source).toContain('local CounterDisplay = Component:extend("CounterDisplay")');
    expect(result.source).not.toContain("local ForeignWidget =");
  }else expect(result.source).toContain('local witness = Component:extend("CounterDisplay")');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-component-literal-"));
  try{
    const outfile=join(dir,"observable.luau");
    const run=(src:string)=>{
      writeFileSync(outfile,`
local trace, marker, prior = {}, {}, {}
local module, fake = {}, {}
function module:extend(name)
  assert(self==module)
  table.insert(trace,"real:"..name)
  return {}
end
function fake:extend(name)
  assert(self==fake)
  table.insert(trace,"other:"..name)
  return {}
end
local env=setmetatable({
  script={Parent={Component=module,Stranger=fake}},
  require=function(x) return x end
},{__index=getfenv()})
local positive, negative, shadow=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
for _,f in ipairs({positive,negative}) do
  local c,capture=f(marker)
  assert(capture()==c)
  local out=table.pack(c:render(nil,17,nil))
  assert(out.n==5 and out[1]==c and out[2]==marker and out[3]==nil and out[4]==17 and out[5]==nil)
end
local c,capture=shadow(marker,prior)
local a,b=capture()
assert(a==c and b==prior)
local out=table.pack(c:render(nil,17,nil))
assert(out.n==6 and out[1]==prior and out[2]==c and out[3]==marker and out[4]==nil and out[5]==17 and out[6]==nil)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],outfile],{encoding:"utf8",timeout:5_000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("rejects a label that would capture an existing formal in the recovered AST",()=>{
  const id=(name:string):Expression=>({kind:"identifier",name});
  const prop=(object:Expression,name:string):Expression=>({kind:"property",object,name});
  const instance:Extract<Statement,{kind:"local"}>={
    kind:"local",names:["extend"],values:[{
      kind:"method-call",object:id("Component"),name:"extend",args:[{kind:"literal",value:"TrackedWidget"}],
      evaluation:{ownerProtoId:1,pc:2,operandPcs:[1]},
    }],
  };
  const ast:Chunk={kind:"chunk",body:{kind:"block",statements:[
    {kind:"local",names:["Component"],values:[{kind:"call",callee:id("require"),args:[prop(prop(id("script"),"Parent"),"Component")]}]},
    {kind:"function-decl",local:true,name:"build",params:["TrackedWidget"],isVararg:false,body:{kind:"block",statements:[
      instance,
      {kind:"function-decl",local:false,name:"extend.render",params:[],isVararg:false,body:{kind:"block",statements:[
        {kind:"return",values:[id("TrackedWidget"),id("extend")]},
      ]}},
      {kind:"return",values:[id("extend")]},
    ]}},
  ]}};
  const before=structuredClone(ast);
  expect(recoverComponentLiteralNames(ast,new Set())).toEqual(before);
});
