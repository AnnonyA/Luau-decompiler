import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {decompile} from "../src/decompile.ts";
import {expect,it} from "vitest";
import {block,chunk,ident,lit,type Expression,type Statement} from "../src/ast/Ast.ts";
import {validateAst} from "../src/ast/AstValidator.ts";
import {printLuau} from "../src/print/LuauPrinter.ts";
import {recoverGenericArrayContracts} from "../src/reconstruct/GenericArrayContracts.ts";

const element=(array="array"):Expression=>({kind:"index",table:ident(array),key:ident("i")});
const length:Expression={kind:"unary",op:"#",argument:ident("array")};
const invocation=(object:string,member:string,args:Expression[]):Statement=>({
  kind:"expression-stmt",expression:{kind:"call",callee:{kind:"property",object:ident(object),name:member},args,open:false},
});
const append=(value:Expression)=>invocation("table","insert",[ident("output"),value]);
const make=(stores:Statement[]=[append(element())],extra:Statement[]=[])=>chunk([{
  kind:"function-decl",local:true,name:"copySlice",params:["array","other"],isVararg:false,body:block([
    {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
    {kind:"numeric-for",name:"i",start:lit(1),stop:length,body:block(stores)},
    ...extra,{kind:"return",values:[ident("output")]},
  ]),
},{kind:"return",values:[ident("copySlice")]}]);
it("presents one preserved generic element type across a fresh returned array",()=>{
  const result=recoverGenericArrayContracts(make());
  expect(validateAst(result)).toEqual([]);
  expect(printLuau(result)).toContain("copySlice<T>(array: { T }, other): { T }");
});
it("does not invent a type relation for injected, mixed or escaped values",()=>{
  for(const ast of [
    make([append(lit(1))]),
    make([append(element()),append(element("other"))]),
    make(undefined,[invocation("unknown","pack",[ident("output")])]),
    make(undefined,[{kind:"local",names:["inner"],values:[lit(2)],types:["T"]}]),
  ])expect(printLuau(recoverGenericArrayContracts(ast))).not.toContain("copySlice<T>");
});

const bytes=(name:string)=>readFileSync(new URL(`./fixtures/generic-array-contract/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;
it("pins the exact six compiler inputs for the generic array contract",()=>{
  for(const line of bytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(bytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("preserves projection order, identity and nil holes at O$o g$g",({o,g})=>{
  const input=bytes(`O${o}g${g}.luauc`);
  const r=decompile(input,{opcodeEncoding:"official"});
  const off=decompile(input,{opcodeEncoding:"official",typeAnnotations:"off"});
  if(!r.ok||!off.ok)throw Error("fixture");
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/copySlots<T>\(\w+: \{ T \}\): \{ T \}/);
  expect(off.source).not.toContain("copySlots<T>");
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-array-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),bytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(bytes("original.luau"));
    expect(original).toBe("length,1,2,3\ttrue\ttrue\tend\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("tracks a consistent mapper input and only credits an explicit matching nil gate",()=>{
  const mappedCall:Expression={kind:"call",callee:ident("other"),args:[element(),ident("i"),ident("array")],open:false};
  const mapped:Statement={kind:"local",names:["mapped"],values:[mappedCall]};
  const gate:Statement={kind:"if",test:{kind:"binary",op:"~=",left:ident("mapped"),right:lit(null)},
    consequent:block([append(ident("mapped"))]),branches:[]};
  const ast=make([mapped,gate]);
  expect(printLuau(recoverGenericArrayContracts(ast)))
    .toContain("copySlice<T, U>(array: { T }, other: (value: T, index: number, array: { T }) -> U?): { U }");
  expect(printLuau(recoverGenericArrayContracts(make([mapped,gate,append(element())]))))
    .not.toContain("copySlice<T");
});

it("retains dictionary key and value types only when their own iterator slots stay paired",()=>{
  const makeDictionary=(iterator:string,reversed=false)=>chunk([{
    kind:"function-decl",local:true,name:"pick",params:["dict"],isVararg:false,body:block([
      {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
      {kind:"generic-for",names:["key","value"],iterators:[{kind:"call",callee:ident(iterator),args:[ident("dict")],open:false}],
        body:block([{kind:"assign",targets:[{kind:"index",table:ident("output"),key:ident(reversed?"value":"key")}],
          values:[ident(reversed?"key":"value")]}])},
      {kind:"return",values:[ident("output")]},
    ]),
  },{kind:"return",values:[ident("pick")]}]);
  expect(printLuau(recoverGenericArrayContracts(makeDictionary("pairs"))))
    .toContain("pick<K, V>(dict: { [K]: V }): { [K]: V }");
  expect(printLuau(recoverGenericArrayContracts(makeDictionary("pairs",true))))
    .toContain(": { [V]: K }");
  expect(printLuau(recoverGenericArrayContracts(makeDictionary("custom"))))
    .not.toContain("pick<K, V>");
});

const recordBytes=(name:string)=>readFileSync(new URL(`./fixtures/generic-dictionary-contract/${name}`,import.meta.url));
it("pins the exact dictionary constructor inputs",()=>{
  for(const line of recordBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(recordBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps an opaque key, false and independent table at O$o g$g",({o,g})=>{
  const input=recordBytes(`O${o}g${g}.luauc`);
  const r=decompile(input,{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/duplicateMap<K, V>\(\w+: \{ \[K\]: V \}\): \{ \[K\]: V \}/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-dictionary-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),recordBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(recordBytes("original.luau"));
    expect(original).toBe("true\ttrue\ttrue\t7\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("ties the vararg element type to projected fixed-array values without changing the pack",()=>{
  const packLoop:Statement={kind:"generic-for",names:["_","item"],iterators:[{
    kind:"call",callee:ident("ipairs"),open:false,args:[{kind:"table",fields:[{value:{kind:"vararg"}}]}],
  }],body:block([append(ident("item"))])};
  const ast=make(undefined,[packLoop]);
  const fn=ast.body.statements[0];
  if(fn?.kind!=="function-decl")throw Error("fixture");
  fn.isVararg=true;
  const result=recoverGenericArrayContracts(ast);
  expect(validateAst(result)).toEqual([]);
  expect(printLuau(result)).toContain("copySlice<T>(array: { T }, other, ...: T): { T }");
  expect(printLuau(result)).toContain("ipairs({ ... })");
  const unproved=make();
  const blind=unproved.body.statements[0];
  if(blind?.kind!=="function-decl")throw Error("fixture");
  blind.isVararg=true;
  expect(printLuau(recoverGenericArrayContracts(unproved))).not.toContain("...: T");
});

const packBytes=(name:string)=>readFileSync(new URL(`./fixtures/generic-vararg-contract/${name}`,import.meta.url));
it("pins the exact generic vararg constructor inputs",()=>{
  for(const line of packBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(packBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps original identity and the first nil pack hole at O$o g$g",({o,g})=>{
  const r=decompile(packBytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/appendItems<T>\([^\n]+\.\.\.: T\): \{ T \}/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-vararg-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),packBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(packBytes("original.luau"));
    expect(original).toBe("true\ttrue\t3\ttrue\ttrue\tfirst\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("gives a proved slice its collection and limit roles while retaining native or custom casing",()=>{
  const makeRange=()=>chunk([{
    kind:"function-decl",local:true,name:"slice",params:["list","index","total"],isVararg:false,body:block([
      {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
      {kind:"numeric-for",name:"i",start:ident("index"),stop:ident("total"),body:block([append(element("list"))])},
      {kind:"return",values:[ident("output")]},
    ]),
  },{kind:"return",values:[ident("slice")]}]);
  expect(printLuau(recoverGenericArrayContracts(makeRange())))
    .toContain("slice<T>(array: { T }, from, to): { T }");
  expect(printLuau(recoverGenericArrayContracts(makeRange(),new Set(["list","index","total"]))))
    .toContain("slice<T>(list: { T }, index, total): { T }");
  expect(printLuau(recoverGenericArrayContracts(makeRange(),new Set(),false)))
    .toContain("slice<T>(list: { T }, index, total): { T }");
});

it("tracks key-only and paired entry projections without manufacturing element relations",()=>{
  const makeProjection=(value:Expression)=>chunk([{
    kind:"function-decl",local:true,name:"project",params:["dictionary"],isVararg:false,body:block([
      {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
      {kind:"generic-for",names:["key","value"],iterators:[{kind:"call",callee:ident("pairs"),args:[ident("dictionary")],open:false}],
        body:block([append(value)])},
      {kind:"return",values:[ident("output")]},
    ]),
  },{kind:"return",values:[ident("project")]}]);
  expect(printLuau(recoverGenericArrayContracts(makeProjection(ident("key")))))
    .toContain("project<K, V>(dictionary: { [K]: V }): { K }");
  expect(printLuau(recoverGenericArrayContracts(makeProjection({kind:"table",fields:[{value:ident("key")},{value:ident("value")}]}))))
    .toContain("project<K, V>(dictionary: { [K]: V }): { [number]: { [number]: K | V } }");
  expect(printLuau(recoverGenericArrayContracts(makeProjection({kind:"table",fields:[{value:ident("key")},{value:lit(4)}]}))))
    .not.toContain("project<K");
});

it("infers both mapper result slots but keeps the original key in the fallback union",()=>{
  const makeMapped=(reversed=false)=>chunk([{
    kind:"function-decl",local:true,name:"map",params:["dictionary","mapper"],isVararg:false,body:block([
      {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
      {kind:"generic-for",names:["key","value"],iterators:[{kind:"call",callee:ident("pairs"),args:[ident("dictionary")],open:false}],
        body:block([
          {kind:"local",names:["first","second"],values:[{kind:"call",callee:ident("mapper"),args:[ident("value"),ident("key"),ident("dictionary")],open:false}]},
          {kind:"assign",targets:[{kind:"index",table:ident("output"),
            key:{kind:"binary",op:"or",left:ident(reversed?"first":"second"),right:ident("key")}}],
            values:[ident(reversed?"second":"first")]},
        ])},
      {kind:"return",values:[ident("output")]},
    ]),
  },{kind:"return",values:[ident("map")]}]);
  expect(printLuau(recoverGenericArrayContracts(makeMapped())))
    .toContain("map<K, V, X, Y>(dictionary: { [K]: V }, mapper: (value: V, key: K, dictionary: { [K]: V }) -> (Y?, X?)): { [K | X]: Y }");
  expect(printLuau(recoverGenericArrayContracts(makeMapped(true)))).not.toContain("map<K");
});

it("names a proved fresh returned collector without renaming native or conflicting names",()=>{
  const result=recoverGenericArrayContracts(make());
  expect(validateAst(result)).toEqual([]);
  expect(printLuau(result)).toContain("local result = {}");
  expect(printLuau(result)).toContain("return result");
  for(const unchanged of [
    recoverGenericArrayContracts(make(),new Set(["output"])),
    recoverGenericArrayContracts(make(),new Set(),false),
    recoverGenericArrayContracts(make(undefined,[{
      kind:"local",names:["result"],values:[lit(1)],
    }])),
    recoverGenericArrayContracts(make(undefined,[{
      kind:"local",names:["typed"],values:[lit(1)],types:["typeof(output)"],
    }])),
  ])expect(printLuau(unchanged)).toContain("return output");
});

it("ties packed selector keys to an ordinary dictionary only at identical keyed stores",()=>{
  const selection=(key:string,escape=false)=>chunk([{
    kind:"function-decl",local:true,name:"selectEntries",params:["data"],isVararg:true,body:block([
      {kind:"local",names:["collect"],values:[ident("ipairs")]},
      {kind:"local",names:["packed"],values:[{kind:"table",fields:[{value:{kind:"vararg"}}]}]},
      {kind:"local",names:["output"],values:[{kind:"table",fields:[]}]},
      ...(escape?[invocation("unknown","modify",[ident("packed")])]:[]),
      {kind:"generic-for",names:["i","selector"],iterators:[
        {kind:"call",callee:ident("collect"),args:[ident("packed")],open:false}],
        body:block([{kind:"assign",targets:[{kind:"index",table:ident("output"),key:ident("selector")}],
          values:[{kind:"index",table:ident("data"),key:ident(key)}]}])},
      {kind:"return",values:[ident("output")]},
    ]),
  },{kind:"return",values:[ident("selectEntries")]}]);
  const recovered=recoverGenericArrayContracts(selection("selector"));
  expect(validateAst(recovered)).toEqual([]);
  expect(printLuau(recovered))
    .toContain("selectEntries<K, V>(dictionary: { [K]: V }, ...: K): { [K]: V }");
  for(const source of [selection("i"),selection("selector",true)])
    expect(printLuau(recoverGenericArrayContracts(source))).not.toContain("selectEntries<K, V>");
});

const selectBytes=(name:string)=>readFileSync(new URL(`./fixtures/vararg-dictionary-selection/${name}`,import.meta.url));
it("pins all six variadic dictionary selector inputs",()=>{
  for(const line of selectBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(selectBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps lookup effects and ignores keys after the pack hole at O$o g$g",({o,g})=>{
  const r=decompile(selectBytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/selectEntries<K, V>\([^\n]+\.\.\.: K\): \{ \[K\]: V \}/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-selector-contract-"));
  try{
    writeFileSync(join(dir,"run.luau"),selectBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(selectBytes("original.luau"));
    expect(original).toBe("true\t42\ttrue\ttrue\tderive,absent\ttrue\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("does not infer a paired dictionary when the value uses a different index",()=>{
  const build=(offset:boolean)=>chunk([{
    kind:"function-decl",local:true,name:"join",params:["keys","values"],isVararg:false,
    body:block([{kind:"local",names:["result"],values:[{kind:"table",fields:[]}]},
      {kind:"numeric-for",name:"i",start:lit(1),stop:{kind:"unary",op:"#",argument:ident("keys")},body:block([
        {kind:"assign",targets:[{
          kind:"index",table:ident("result"),key:{kind:"index",table:ident("keys"),key:ident("i")},
        }],values:[{kind:"index",table:ident("values"),key:offset?
          {kind:"binary",op:"+",left:ident("i"),right:lit(1)}:ident("i")}]},
      ])},{kind:"return",values:[ident("result")]}]),
  },{kind:"return",values:[ident("join")]}]);
  expect(printLuau(recoverGenericArrayContracts(build(false)))).toContain("join<K, V>(keys: { K }, values: { V }): { [K]: V }");
  expect(printLuau(recoverGenericArrayContracts(build(true)))).not.toContain("join<K, V>");
});

const pairedBytes=(name:string)=>readFileSync(new URL(`./fixtures/paired-dictionary-contract/${name}`,import.meta.url));
it("pins all six paired dictionary inputs",()=>{
  for(const line of pairedBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(pairedBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps opaque keys, false, nil and ordered lookups at O$o g$g",({o,g})=>{
  const r=decompile(pairedBytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/join<K, V>\(\w+: \{ K \}, \w+: \{ V \}\): \{ \[K\]: V \}/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-paired-dictionary-"));
  try{
    writeFileSync(join(dir,"run.luau"),pairedBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(pairedBytes("original.luau"));
    expect(original).toBe("true\ttrue\ttrue\t1,2,3\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("recognizes only a nil-gated projected membership write",()=>{
  const program=(guarded:boolean,stored:Expression)=>chunk([{
    kind:"function-decl",local:true,name:"mapMembers",params:["set","mapper"],isVararg:false,
    body:block([{kind:"local",names:["result"],values:[{kind:"table",fields:[]}]},
      {kind:"generic-for",names:["key","_"],iterators:[{
        kind:"call",callee:ident("pairs"),args:[ident("set")],open:false,
      }],body:block([
        {kind:"local",names:["mappedKey"],values:[{kind:"call",callee:ident("mapper"),args:[ident("key"),ident("set")],open:false}]},
        {kind:"if",test:guarded?{kind:"binary",op:"~=",left:ident("mappedKey"),right:lit(null)}:ident("mappedKey"),branches:[],
          consequent:block([{kind:"assign",targets:[{kind:"index",table:ident("result"),key:ident("mappedKey")}],values:[stored]}])},
      ])},{kind:"return",values:[ident("result")]}]),
  },{kind:"return",values:[ident("mapMembers")]}]);
  expect(printLuau(recoverGenericArrayContracts(program(true,lit(true))))).toContain("mapMembers<T, U>");
  expect(printLuau(recoverGenericArrayContracts(program(false,lit(true))))).not.toContain("mapMembers<T, U>");
  expect(printLuau(recoverGenericArrayContracts(program(true,lit(false))))).not.toContain("mapMembers<T, U>");
});

const membershipBytes=(name:string)=>readFileSync(new URL(`./fixtures/membership-mapping/${name}`,import.meta.url));
it("pins all six native member-mapping inputs",()=>{
  for(const line of membershipBytes("sha256.txt").toString().trim().split("\n")){
    const [hash,name]=line.split("  ");
    expect(createHash("sha256").update(membershipBytes(name!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("keeps false, nil, identity and fixed scalar mapping at O$o g$g",({o,g})=>{
  const r=decompile(membershipBytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/mapMembers<T, U>\([^\n]+\): \{ \[U\]: boolean \}/);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-member-map-"));
  try{
    writeFileSync(join(dir,"run.luau"),membershipBytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(membershipBytes("original.luau"));
    expect(original).toBe("true\ttrue\ttrue\ttrue\ttrue\ttrue\ttrue\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
