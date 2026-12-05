import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read = (f:string) => readFileSync(new URL("./fixtures/native-callback-line-layout/"+f,import.meta.url));

it.each(["O0g1+l1","O1g2+l1"])("preserves one native error-line shift across adjacent callback calls (%s)",profile=>{
  const file=profile+".luauc", bytes=read(file);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    read("sha256.txt").toString().split("\n").find(line=>line.endsWith("  "+file))?.split(" ")[0]);
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if (!result.ok) throw Error(result.error);
  expect(result.validation).toEqual([]);
  const calls=(source:string)=>source.split("\n").flatMap((line,index)=>
    /\"(?:first|middle|last)\", function\(/.test(line)?[index]:[]);
  const actual=calls(result.source), originalSource=read("probe.luau").toString(), original=calls(originalSource);
  expect(actual).toHaveLength(3);
  expect(actual.map(i=>i-actual[0]!)).toEqual(original.map(i=>i-original[0]!));
  expect(result.source).toMatch(/^local \w+ = \{\}; .*"last", function\(/m);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if (!vm) return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-callback-line-layout-"));
  try {
    const path=join(dir,"runner.luau");
    const run=(source:string)=>{
      writeFileSync(path,`assert(loadstring([====[\n${source}\n]====], "@prog"))()\n`);
      return execFileSync(vm,[path],{encoding:"utf8"});
    };
    const want=run(originalSource), got=run(result.source), line=/prog:(\d+):/g;
    expect(got.replace(line,"prog:?:")).toBe(want.replace(line,"prog:?:"));
    const find=(text:string)=>Array.from(text.matchAll(line),group=>Number(group[1]));
    const originalLines=find(want), renderedLines=find(got);
    expect(originalLines).toHaveLength(3);
    expect(renderedLines).toHaveLength(3);
    expect(new Set(renderedLines.map((n,i)=>n-originalLines[i]!)).size).toBe(1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it.each(["generated", "authored", "different line"] as const)(
  "does not charge a line for a generated lifetime wrapper around a proved callback (%s)", async kind=>{
    const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
    const {printLuau}=await import("../src/print/LuauPrinter.js");
    const loop=chunk([{kind:"do", ...(kind!=="authored"?{generatedLifetimeScope:true as const}:{}),
      body:block([{kind:"local",names:["status","message"],values:[{
        kind:"call",callee:ident("pcall"),open:false,nativeSourceLine:9,
        evaluation:{ownerProtoId:0,pc:2,operandPcs:[]},args:[{
          kind:"function-expr",params:[],isVararg:false,
          line:kind==="different line"?10:9,nativeSingleLineBody:true,nativeLastBodyLine:9,
          creationSite:{ownerProtoId:0,pc:0},body:block([{kind:"return",values:[lit(14)]}]),
        }],
      }]}])}]);
    expect(printLuau(loop).startsWith("do local status, message = pcall(")).toBe(kind==="generated");
    expect(printLuau(loop,{functionLineComments:true})).toMatch(/^do\n    local status, message = pcall\(/u);
  });

it.each([false,true])("preserves proved absolute callback lines across a generated header (%s)",async generated=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const callee=(line:number)=>({
    kind:"function-expr" as const,params:[],isVararg:false,line,nativeSingleLineBody:true as const,
    nativeLastBodyLine:line,creationSite:{ownerProtoId:0,pc:line},
    body:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("error"),
      args:[lit("line -- in a string")],open:false}}]),
  });
  const checked=(line:number,name:string,materialized:boolean)=>({
    kind:"local" as const,names:[name+"ok",name+"error"],values:[{
      kind:"call" as const,callee:ident("pcall"),open:false,nativeSourceLine:line,
      evaluation:{ownerProtoId:0,pc:line+1,operandPcs:[]},
      args:[materialized?ident("callback"):callee(line)],
    }],
  });
  const tail=[
    checked(15,"three",false),
    {kind:"expression-stmt" as const,expression:{kind:"call" as const,callee:ident("print"),
      args:[ident("oneerror"),ident("twoerror"),ident("threeerror")],open:false}},
  ];
  const tree=chunk([
    ...Array.from({length:12},(_,i)=>({kind:"local" as const,names:["filler"+i],values:[lit(i)]})),
    {kind:"do",body:block([
      checked(10,"one",false),
      {kind:"local",names:["callback"],values:[callee(12)]},
      checked(12,"two",true),
      ...(generated?[{kind:"do" as const,generatedLifetimeScope:true as const,body:block(tail)}]:tail),
    ])},
  ]);
  const ordinary=printLuau(tree);
  const adjusted=printLuau(tree,{nativeLinePrefix:2});
  const nativeRows=adjusted.split("\n").flatMap((line,i)=>/local (?:one|two|three)ok\b/.test(line)?[i+3]:[]);
  expect(nativeRows).toEqual([10,12,15]);
  expect(adjusted).not.toBe(ordinary);
  expect(adjusted.match(/"line -- in a string"/g)).toHaveLength(3);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm) {
    const dir=mkdtempSync(join(tmpdir(),"luvex-line-origins-"));
    try {
      const path=join(dir,"test.luau");
      writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+adjusted)+', "@prog"))()\n');
      const out=execFileSync(vm,[path],{encoding:"utf8"});
      expect([...out.matchAll(/prog:(\d+):/g)].map(m=>Number(m[1]))).toEqual([10,12,15]);
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
});

it.each([false,true])("keeps the first physical callback row when the prefix can fit (%s)",async tooLong=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const checked=(line:number)=>({
    kind:"local" as const,names:["ok"+line,"message"+line],values:[{
      kind:"call" as const,callee:ident("pcall"),open:false,nativeSourceLine:line,
      evaluation:{ownerProtoId:0,pc:line+1,operandPcs:[]},
      args:[{
        kind:"function-expr" as const,params:[],isVararg:false,
        line,nativeLastBodyLine:line,nativeSingleLineBody:true as const,
        creationSite:{ownerProtoId:0,pc:line},
        body:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("error"),args:[lit("keep --")],open:false}}]),
      }],
    }],
  });
  const ast=chunk([{kind:"do",body:block([
    {kind:"local",names:["leading"],values:[lit(tooLong?"a".repeat(300):"first")]},
    checked(3),checked(5),checked(7),
    {kind:"expression-stmt",expression:{kind:"call",callee:ident("print"),open:false,
      args:[ident("leading"),ident("message3"),ident("message5"),ident("message7")]}},
  ])}]);
  const actual=printLuau(ast,{nativeLinePrefix:2});
  const lines=actual.split("\n").flatMap((row,i)=>/local ok\d+, message/.test(row)?[i+3]:[]);
  if(tooLong){
    expect(actual).toBe(printLuau(ast));
    expect(lines[0]).toBeGreaterThan(3);
    return;
  }
  expect(lines).toEqual([3,5,7]);
  expect(actual.startsWith('do local leading = "first" local ok3')).toBe(true);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),"luvex-leading-anchor-"));
    try{
      const path=join(dir,"leading.luau");
      writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+actual)+', "@prog"))()\n');
      const out=execFileSync(vm,[path],{encoding:"utf8"});
      expect(out).toBe("first\tprog:3: keep --\tprog:5: keep --\tprog:7: keep --\n");
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

it("fits nested layout without consuming the newline of a literal value",async()=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const value={kind:"function-expr" as const,params:[],isVararg:false,body:block([{kind:"return",values:[lit("line one\nline two")]}])};
  const checked=(line:number)=>({
    kind:"local" as const,names:["ok"+line,"err"+line],values:[{
      kind:"call" as const,callee:ident("pcall"),open:false,nativeSourceLine:line,
      evaluation:{ownerProtoId:0,pc:line+1,operandPcs:[]},
      args:[{
        kind:"function-expr" as const,params:[],isVararg:false,line,
        nativeLastBodyLine:line,nativeSingleLineBody:true as const,creationSite:{ownerProtoId:0,pc:line},
        body:block([{kind:"expression-stmt",expression:{kind:"call",callee:ident("error"),args:[lit("line")],open:false}}]),
      }],
    }],
  });
  const tree=chunk([
    {kind:"local",names:["bundle"],values:[{kind:"table",fields:[{value},{value:{...value}}]}]},
    checked(6),checked(7),checked(9),
    {kind:"expression-stmt",expression:{kind:"call",callee:ident("print"),open:false,args:[
      {kind:"call",callee:{kind:"index",table:ident("bundle"),key:lit(2)},args:[],open:false},
      ident("err6"),ident("err7"),ident("err9"),
    ]}},
  ]);
  const actual=printLuau(tree,{nativeLinePrefix:2});
  expect(actual.split("\n").flatMap((row,i)=>/local ok\d+, err/.test(row)?[i+3]:[])).toEqual([6,7,9]);
  expect(actual.match(/"line one\\nline two"/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),"luvex-nested-layout-"));
    try{
      const path=join(dir,"test.luau");
      writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+actual)+', "@prog"))()\n');
      const out=execFileSync(vm,[path],{encoding:"utf8"});
      expect(out).toBe("line one\nline two\tprog:6: line\tprog:7: line\tprog:9: line\n");
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

it.each([false,true])("aligns a native multiline callback through a proved lexical wrapper (%s)",async shadowed=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const forward={kind:"function-decl" as const,local:true,name:"protect",params:["tag","callback"],isVararg:true,
    creationSite:{ownerProtoId:0,pc:1},body:block([
      {kind:"local",names:["result"],values:[{kind:"table",fields:[{value:{
        kind:"call",callee:ident("pcall"),args:[ident("callback"),{kind:"vararg"}],open:true,
        evaluation:{ownerProtoId:1,pc:8,operandPcs:[1,2,3]},
      }}]}]},
      {kind:"expression-stmt",expression:{kind:"call",callee:ident("print"),args:[
        ident("tag"),{kind:"index",table:ident("result"),key:lit(2)},
      ],open:false}},
    ])};
  const call=(n:number)=>({kind:"expression-stmt" as const,expression:{
    kind:"call" as const,callee:ident("protect"),open:false,nativeSourceLine:n,
    evaluation:{ownerProtoId:0,pc:n+1,operandPcs:[0,1,n]},
    args:[lit("tag"+n),{kind:"function-expr" as const,params:[],isVararg:false,line:n,
      nativeLastBodyLine:n+1,creationSite:{ownerProtoId:0,pc:n},
      body:block([{kind:"return",values:[{kind:"property",object:lit(null),name:"missing"}]}]),
    }],
  }});
  const ast=chunk([
    ...(shadowed?[{kind:"local" as const,names:["pcall"],values:[ident("pcall")]}]:[]),
    forward,call(22),
    {kind:"local",names:["gap"],values:[lit("keep safe")]},
    call(25),call(28),
  ]);
  const actual=printLuau(ast,{nativeLinePrefix:2});
  if(shadowed){
    expect(actual).toBe(printLuau(ast));
    return;
  }
  // The local can share the next header without moving the preceding
  // callback's body or changing the value of its quoted marker.
  expect(actual.split("\n").flatMap((row,i)=>/protect\("tag\d+", function\(/.test(row)?[i+3]:[])).toEqual([22,25,28]);
  expect(actual).toContain('"keep safe"');
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),"luvex-protected-forwarder-"));
    try{
      const path=join(dir,"test.luau");
      writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+actual)+', "@prog"))()\n');
      const out=execFileSync(vm,[path],{encoding:"utf8"});
      expect([...out.matchAll(/prog:(\d+):/g)].map(m=>Number(m[1]))).toEqual([23,26,29]);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});

it("keeps protected origins after a dense native prefix without changing execution order",async()=>{
  const {block,chunk,ident,lit}=await import("../src/ast/Ast.js");
  const {printLuau}=await import("../src/print/LuauPrinter.js");
  const invoke=(name:string,args:import("../src/ast/Ast.js").Expression[])=>({
    kind:"expression-stmt" as const,expression:{kind:"call" as const,callee:ident(name),open:false,args},
  });
  const checked=(line:number)=>({
    kind:"local" as const,names:["status"+line,"message"+line],values:[{
      kind:"call" as const,callee:ident("pcall"),open:false,nativeSourceLine:line,
      evaluation:{ownerProtoId:0,pc:line+1,operandPcs:[]},
      args:[{
        kind:"function-expr" as const,params:[],isVararg:false,line,
        nativeLastBodyLine:line,nativeSingleLineBody:true as const,
        creationSite:{ownerProtoId:0,pc:line},body:block([invoke("error",[lit("dense")])]),
      }],
    }],
  });
  const tree=chunk([
    invoke("print",[lit("z".repeat(252))]),
    ...Array.from({length:40},(_,i)=>invoke("print",[lit(i),lit("x".repeat(17))])),
    checked(9),checked(10),checked(11),
    invoke("print",[ident("message9"),ident("message10"),ident("message11")]),
  ]);
  const ordinary=printLuau(tree), adjusted=printLuau(tree,{nativeLinePrefix:2});
  const lines=adjusted.split("\n").flatMap((row,index)=>/local status\d+, message/.test(row)?[index+3]:[]);
  expect(lines).toEqual([9,10,11]);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(vm){
    const dir=mkdtempSync(join(tmpdir(),"luvex-dense-line-layout-"));
    try{
      const path=join(dir,"dense.luau");
      const run=(source:string)=>{
        writeFileSync(path,"assert(loadstring("+JSON.stringify("\n\n"+source)+', "@prog"))()\n');
        return execFileSync(vm,[path],{encoding:"utf8"});
      };
      const want=run(ordinary), got=run(adjusted);
      expect(got.replace(/prog:\d+:/g,"prog:?:")).toBe(want.replace(/prog:\d+:/g,"prog:?:"));
      expect([...got.matchAll(/prog:(\d+):/g)].map(m=>Number(m[1]))).toEqual([9,10,11]);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
