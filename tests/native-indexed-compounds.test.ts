import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {block,chunk,ident,lit,type Expression} from "../src/ast/Ast.js";
import {recoverIndexedCompounds} from "../src/reconstruct/IndexedCompounds.js";
import {printLuau} from "../src/print/LuauPrinter.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it("does not collapse repeated global or dynamically evaluated index operands",()=>{
 const index=(table:Expression,key:Expression):Expression=>({kind:"index",table,key});
 const dynamic=():Expression=>({kind:"call",callee:ident("key"),args:[],open:false});
 const assignment=(target:Expression,old:Expression)=>({kind:"assign" as const,targets:[target],
   values:[{kind:"binary" as const,op:"+" as const,left:old,right:lit(1)}]});
 const ast=chunk([
  assignment(index(ident("globalObject"),lit(4)),index(ident("globalObject"),lit(4))),
  {kind:"local",names:["tbl"],values:[{kind:"table",fields:[]}]},
  assignment(index(ident("tbl"),dynamic()),index(ident("tbl"),dynamic())),
  assignment(index(ident("tbl"),lit(4)),index(ident("tbl"),lit(4))),
 ]);
 const output=printLuau(recoverIndexedCompounds({...ast,body:block(ast.body.statements)},
   {version:14,typesVersion:3,mainProtoId:0,strings:[],userdataTypes:[],prototypes:[]}));
 expect(output).toContain("globalObject[4] = globalObject[4] + 1");
 expect(output).toContain("tbl[key()] = tbl[key()] + 1");
 expect(output).toContain("tbl[4] += 1");
});

it.skipIf(!compiler||!vm)("retains the original indexed receiver and key across lookups and RHS effects",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-indexed-compound-")),file=join(dir,"run.luau");
 const source=[
  'local t, key',
  'local other = { x = 100 }',
  'local old=setmetatable({}, {',
  '    __index = function(_,k) print("read",k) t=other key="other" return 7 end,',
  '    __newindex = function(_,k,v) print("write",k,v) end,',
  '})',
  't=old key="x"',
  'local function rhs(...) print("rhs",key,t==other) key="last" return ... end',
  't[key] += rhs(4,nil)',
  'local table2 = { data = { 3, 4 } }',
  'for i=1,2 do table2.data[i] ^= 2 end',
  'print(other.x,key,table2.data[1],table2.data[2],other.last)',
  '',
 ].join("\n");
 try {
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   writeFileSync(file,source);
   const bytes=execFileSync(compiler!,["--binary",...flags,file]);
   const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!result.ok)throw Error(result.error);
   expect(result.validation).toEqual([]);
   expect(result.source).toContain("^= 2");
   const run=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const stdout=run(result.source);
   expect(stdout).toBe(run(source));
   expect(stdout).toContain("read\tx\nrhs\tother\ttrue");
   const ordinary=source.replace("t[key] += rhs(4,nil)","t[key] = t[key] + rhs(4,nil)");
   writeFileSync(file,ordinary);
   const fromOrdinary=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
   if(!fromOrdinary.ok)throw Error(fromOrdinary.error);
   expect(run(fromOrdinary.source)).toBe(run(ordinary));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
