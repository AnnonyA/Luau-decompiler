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

it.each([205,550])("backs %i proven scalar slots with private storage above the local limit",(count)=>{
  const out=sample(count), names=analyzeBindings(out.body);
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
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(`changed\tpublic global\t${count}\t${count}\t38\n`);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it("keeps low-pressure frames as ordinary locals",()=>{
  expect(analyzeBindings(sample(20).body).bindings.some(b=>/^luvexScratch/.test(b.name))).toBe(false);
});

it("releases closed numeric staging locals in a wide constructor without moving observable reads",()=>{
  const constant=(n:number,depth:number):Expression=>depth===0?lit(n):{
    kind:"binary",op:"+",left:constant(n,depth-1),right:constant(0,depth-1),
  };
  const count=4_100;
  const statements:Statement[]=[local("observable",call("produce")),
    {kind:"function-decl",local:true,name:"captured",params:[],isVararg:false,
      body:block([{kind:"return",values:[ident("observable")]}])},
  ];
  for(let i=1;i<=count;i++)statements.push(local("entry"+i,constant(i,6)));
  statements.push(effect("mark"),{kind:"return",values:[
    {kind:"table",fields:Array.from({length:count},(_,i)=>({value:ident("entry"+(i+1))}))},
    call("captured"),call("tail"),
  ]});
  const result=boundLocalLifetimes(chunk(statements),{foldSingleUseTemps:false});
  const bindings=analyzeBindings(result.body).bindings;
  expect(bindings.some(b=>/^entry\d+$/.test(b.name))).toBe(false);
  expect(bindings.find(b=>b.name==="observable")).toMatchObject({captured:true});
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-wide-constants-"));
  try{
    const file=join(d,"run.luau");
    writeFileSync(file,`
local seen={}
local function produce() table.insert(seen,"produce"); return "retained", "discarded" end
local function mark() table.insert(seen,"mark") end
local function tail() table.insert(seen,"tail"); return "first", "second" end
local rows,held,a,b=(function()
${printLuau(result)}
end)()
assert(#rows==${count} and rows[1]==1 and rows[${count}]==${count})
print(held,a,b,table.concat(seen,","))
`);
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe("retained\tfirst\tsecond\tproduce,mark,tail\n");
  }finally{rmSync(d,{recursive:true,force:true});}
});

it("combines private row and scalar storage when neither fits the frame alone",()=>{
  const count=205, statements:Statement[]=[];
  for(let i=1;i<=count;i++)statements.push(local("item"+i,call("produce",[lit(i)])));
  for(let i=1;i<=count;i++)statements.push(local("list"+i,{kind:"table",fields:[
    {value:{kind:"index",table:ident("object"),key:lit(i)}},
  ]}));
  statements.push({kind:"function-decl",local:true,name:"readFirst",params:[],isVararg:false,
    body:block([{kind:"return",values:[ident("list1")]}])});
  const list=(prefix:string):Expression=>({kind:"table",
    fields:Array.from({length:count},(_,i)=>({value:ident(prefix+(i+1))})),
  });
  statements.push(local("rows",list("list")),local("values",list("item")),
    effect("inspect",[ident("rows"),ident("values")]),
    {kind:"return",values:[ident("rows"),ident("values"),call("readFirst"),call("tail")]});
  const result=boundLocalLifetimes(chunk(statements),{foldSingleUseTemps:false});
  const bindings=analyzeBindings(result.body).bindings;
  expect(bindings.some(b=>b.name==="luvexRows")).toBe(true);
  expect(bindings.some(b=>b.name==="luvexScratch")).toBe(true);
  expect(bindings.find(b=>b.name==="list1")).toMatchObject({captured:true});
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-mixed-pressure-"));
  try{
    const file=join(d,"run.luau");
    writeFileSync(file,`
local made, read = 0, 0
local function produce(i)
  made+=1; assert(i==made and read==0)
  return if i==7 then nil else i*2, "discarded"
end
local object=setmetatable({}, {__index=function(_,i)
  read+=1; assert(made==${count} and i==read); return i
end})
local function inspect(rows,values) assert(rows[1][1]==1 and values[7]==nil) end
local function tail() assert(read==${count}); return "first", "second" end
local rows,values,captured,a,b=(function()
${printLuau(result)}
end)()
assert(rows[1]==captured and rows[${count}][1]==${count})
assert(values[6]==12 and values[7]==nil and values[8]==16)
print(a,b,made,read)
`);
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(`first\tsecond\t${count}\t${count}\n`);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it("budgets private child scopes with the enclosing frame's active locals",()=>{
  const parentCount=45, count=165;
  const parent=Array.from({length:parentCount},(_,i)=>"held"+(i+1));
  const child=Array.from({length:count},(_,i)=>"item"+(i+1));
  const list=(names:string[]):Expression=>({kind:"table",fields:names.map(name=>({value:ident(name)}))});
  const result=boundLocalLifetimes(chunk([
    {kind:"local",names:parent,values:parent.map((_,i)=>lit(i+1))},
    {kind:"do",body:block([
      ...child.map((name,i)=>local(name,call("produce",[lit(i+1)]))),
      {kind:"return",values:[list(parent),list(child),call("tail")]},
    ])},
  ]),{foldSingleUseTemps:false});
  const bindings=analyzeBindings(result.body).bindings;
  expect(bindings.some(b=>b.name==="luvexScratch")).toBe(true);
  expect(bindings.find(b=>b.name==="held45")?.reads).toHaveLength(1);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const d=mkdtempSync(join(tmpdir(),"luvex-inherited-pressure-"));
  try{
    const file=join(d,"run.luau");
    writeFileSync(file,`
local made=0
local function produce(i)
  made+=1; assert(i==made); return if i==3 then nil else i, "discarded"
end
local function tail() return "left", "right" end
local parent,child,a,b=(function()
${printLuau(result)}
end)()
assert(#parent==${parentCount} and parent[${parentCount}]==${parentCount})
assert(child[2]==2 and child[3]==nil and child[${count}]==${count})
print(a,b,made)
`);
    expect(execFileSync(vm,[file],{encoding:"utf8",timeout:5000})).toBe(`left\tright\t${count}\n`);
  }finally{rmSync(d,{recursive:true,force:true});}
});

it("does not bill enclosing locals to a separately compiled closure",()=>{
  const outer=Array.from({length:45},(_,i)=>"held"+(i+1));
  const inner=Array.from({length:165},(_,i)=>"item"+(i+1));
  const result=boundLocalLifetimes(chunk([
    {kind:"local",names:outer,values:outer.map((_,i)=>lit(i+1))},
    {kind:"function-decl",local:true,name:"inner",params:[],isVararg:false,body:block([
      ...inner.map((name,i)=>local(name,call("produce",[lit(i+1)]))),
      {kind:"return",values:[ident("held45"),
        {kind:"table",fields:inner.map(name=>({value:ident(name)}))},
      ]},
    ])},
    {kind:"return",values:[ident("inner")]},
  ]),{foldSingleUseTemps:false});
  const bindings=analyzeBindings(result.body).bindings;
  expect(bindings.some(b=>b.name==="luvexScratch")).toBe(false);
  expect(bindings.find(b=>b.name==="held45")).toMatchObject({captured:true});
  expect(bindings.filter(b=>/^item\d+$/.test(b.name))).toHaveLength(inner.length);
});
