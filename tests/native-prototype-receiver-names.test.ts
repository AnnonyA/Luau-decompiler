import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

import {block,ident,lit,type Chunk,type Expression,type Statement} from "../src/ast/Ast.js";
import {recoverPrototypeReceiverNames} from "../src/reconstruct/PrototypeReceiverNames.js";

type Fn=Extract<Statement,{kind:"function-decl"}>;
const read=(file:string)=>readFileSync(new URL(`./fixtures/native-prototype-receiver-names/${file}`,import.meta.url));
it("pins the native variadic formal records",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it("names only a receiver forwarding to a sibling on the same installed prototype",()=>{
  const prop=(object:Expression,name:string):Expression=>({kind:"property",object,name});
  const make=(n:string,member:string,pc:number):Fn=>({
    kind:"function-decl",name:n,local:true,params:["object"],isVararg:false,
    body:block([{kind:"return",values:[{kind:"method-call",object:ident("object"),name:member,args:[],open:false,
      evaluation:{ownerProtoId:pc,pc:3,operandPcs:[0]}}]}])
  });
  const born:Statement={kind:"local",names:["Factory"],values:[{kind:"table",fields:[{name:"prototype",value:{kind:"table",fields:[]}}]}]};
  const install=(n:string,prototype:boolean):Statement=>({kind:"assign",
    targets:[prop(prototype?prop(ident("Factory"),"prototype"):ident("Factory"),n)],values:[ident(n)]});
  const base:Fn={kind:"function-decl",name:"base",local:true,params:["object"],isVararg:false,body:block([{kind:"return",values:[lit(7)]}])};
  const first=make("one","base",1),negative=make("wrong","outsider",2),staticCase=make("staticCase","base",3);
  const discarded=make("discarded","discarded",4),refuse=make("refuse","discarded",5);
  const overwrite=install("discarded",true) as Extract<Statement,{kind:"assign"}>;
  overwrite.values=[lit(5)];
  const ast:Chunk={kind:"chunk",body:block([born,base,install("base",true),first,install("one",true),
    negative,install("wrong",true),staticCase,install("staticCase",false),
    discarded,install("discarded",true),refuse,install("refuse",true),overwrite])};
  recoverPrototypeReceiverNames(ast,new Set());
  expect(first.params).toEqual(["self"]);
  expect(negative.params).toEqual(["object"]);
  expect(staticCase.params).toEqual(["object"]);
  expect(refuse.params).toEqual(["object"]);
  expect(first.body.statements[0]).toMatchObject({values:[{object:{kind:"identifier",name:"self"}}]});
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves explicit variadic receiver name and return pack in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g2")){
    expect(result.source).toContain("function Class.prototype.forward(receiver, ...)");
    expect(result.source).toContain("function Class.generic(receiver, ...)");
    expect(result.source).not.toContain(":forward(...)");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-prototype-receiver-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local Class=assert(loadstring(${JSON.stringify(src)}))()
local token={}
local instance=setmetatable({sentinel=token},Class)
local function check(...)
    local a=table.pack(...)
    assert(a.n==5 and a[1]==token and a[2]==nil and a[3]==3 and a[4]==nil and a[5]==nil)
end
check(instance:forward(nil,3,nil,nil))
check(Class.generic(instance,nil,3,nil,nil))
instance.alien=function(self,...) assert(self==instance);return token,... end
check(instance:unrelated(nil,3,nil,nil))
print("prototype")
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
