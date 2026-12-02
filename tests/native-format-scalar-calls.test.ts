import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {chunk,ident,lit,type Expression} from "../src/ast/Ast.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {printLuau} from "../src/print/LuauPrinter.js";

it("keeps a real open argument pack or local foldable math lookup",()=>{
 const nested:Expression={kind:"method-call",object:ident("obj"),name:"values",args:[],open:false};
 const format=(arg:Expression,open:boolean):Expression=>({
  kind:"method-call",object:lit("value:%*"),name:"format",args:[arg],open,
 });
 expect(printLuau(chunk([{kind:"local",names:["t"],values:[format(nested,true)]}])))
  .toContain(':format(obj:values())');
 expect(printLuau(chunk([{kind:"local",names:["t"],values:[format({kind:"paren",expression:nested},false)]}])))
  .toContain('value:{obj:values()}');
 const round:Expression={kind:"call",callee:{kind:"property",object:ident("math"),name:"round"},args:[lit(2)],open:false};
 const ordinary={kind:"local",names:["n"],values:[format({kind:"paren",expression:round},false)]} as const;
 expect(printLuau(chunk([{...ordinary,names:["n"],values:[...ordinary.values]}]))).toContain('value:{math.round(2)}');
 expect(printLuau(chunk([{kind:"local",names:["math"],values:[ident("replacement")]},
  {...ordinary,names:["n"],values:[...ordinary.values]}]))).toContain(':format((math.round(2)))');
});

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores scalar formatted methods without dropping argument execution",()=>{
 const fixture=[
  'local object = {}',
  'function object:value() print("call"); return "first", nil, "next" end',
  'local s = `value:{object:value()} rounded:{math.round(2.5)} count:{select("#", ...)}`',
  'print(s)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-format-scalars-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
   const flags=["-O"+opt,"-g2","--fflags=false"];
   const invoke=(s:string)=>{
    writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   writeFileSync(file,fixture);
   const bytes=execFileSync(compiler!,["--binary",...flags,file]),out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source).toMatch(/`value:\{.+:value\(\)\} rounded:/);
   expect(invoke(out.source)).toBe(invoke(fixture));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
