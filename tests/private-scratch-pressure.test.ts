import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,it } from "vitest";
import { block,chunk,ident,lit,type Expression,type Statement } from "../src/ast/Ast.ts";
import { boundLocalLifetimes } from "../src/reconstruct/LocalLifetimes.ts";
import { analyzeBindings } from "../src/analysis/Bindings.ts";
import { printLuau } from "../src/print/LuauPrinter.ts";

const call=(name:string,args:Expression[]=[]):Expression=>({kind:"call",callee:ident(name),args,open:false});
const effect=(name:string,args:Expression[]=[]):Statement=>({kind:"expression-stmt",expression:call(name,args)});
const local=(name:string,value:Expression):Statement=>({kind:"local",names:[name],values:[value]});

function sample(count:number) {
  const statements:Statement[]=[
    local("held",lit("initial")),
    {kind:"function-decl",local:true,name:"readHeld",params:[],isVararg:false,
     body:block([{kind:"return",values:[ident("held")]}])},
  ];
  for(let i=1;i<=count;i++){
    statements.push(local("item"+i,call("produce",[lit(i)])),effect("mark",[lit(i)]));
  }
  for(let i=1;i<=38;i++){
    statements.push(local("short"+i,call("short",[lit(i)])),effect("markShort",[lit(i)]),
      effect("seeShort",[ident("short"+i)]));
  }
  for(let i=1;i<=count;i++)statements.push(effect("observe",[lit(i),ident("item"+i)]));
  statements.push({kind:"assign",targets:[ident("held")],values:[lit("changed")]},
    {kind:"return",values:[call("readHeld"),ident("luvexScratch"),
      {kind:"table",fields:Array.from({length:count},(_,i)=>({value:ident("item"+(i+1))}))}]});
  return boundLocalLifetimes(chunk(statements),{foldSingleUseTemps:false});
}

it("backs proven scalar slots with private storage above the local limit",()=>{
  const count=205, out=sample(count), names=analyzeBindings(out.body);
  expect(names.bindings.some(b=>b.name==="luvexScratch_")).toBe(true);
  expect(names.bindings.find(b=>b.name==="held")).toMatchObject({captured:true});
  expect(names.globals.has("luvexScratch")).toBe(true);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-scratch-pressure-"));
  try {
    const file=join(d,"run.luau");
    writeFileSync(file,`
luvexScratch="public global"
local made,seen,shortSeen=0,0,0
local function produce(i)
  made+=1; assert(i==made); return if i==7 then nil else i*2, "extra"
end
local function mark(i) assert(made==i) end
local function short(i) return i end
local function markShort(i) assert(i==shortSeen+1) end
local function seeShort(i) shortSeen+=1; assert(i==shortSeen) end
local function observe(i,v)
  seen+=1; assert(seen==i and (if i==7 then v==nil else v==i*2))
end
local value,public=(function()
${printLuau(out)}
end)()
print(value, public, made, seen, shortSeen)
`);
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("changed\tpublic global\t205\t205\t38\n");
  }finally{rmSync(d,{recursive:true,force:true});}
});

it("keeps low-pressure frames as ordinary locals",()=>{
  expect(analyzeBindings(sample(20).body).bindings.some(b=>/^luvexScratch/.test(b.name))).toBe(false);
});
