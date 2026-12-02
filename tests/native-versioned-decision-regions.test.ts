import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("separates adjacent inline decision packets sharing every source line",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-versioned-decisions-")),file=join(dir,"program.luau");
  const source=`local function category(value)
    local num = tonumber(value)
    if num then return "number " .. num * 2 end
    local word = string.match(value, "^%a+")
    if word then return "word " .. word end
    local mark = string.match(value, "^%p")
    if mark then return "mark " .. mark end
    return "other"
end
emit(category("21"), category("count"), category("?"), category("  "), ...)
return category
`;
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});};
    const run=(s:string)=>{
      writeFileSync(file,`local dispatch=assert(loadstring(${JSON.stringify(s)}, "input"))
local m=string.match
setfenv(dispatch,setmetatable({
    tonumber=function(s)print("tonumber",s,debug.info(2,"n"));return tonumber(s)end,
    string={match=function(s,p)print("match",s,p,debug.info(2,"n"));return m(s,p)end},
    emit=function(...) print("values",select("#",...), ...) end,
},{__index=getfenv()}))
local f=dispatch("one",nil,"three",nil)
print("retained",f("word"))`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const build=(s:string)=>{
      const compiled=decompile(compile(s),parseQueryOptions(new URLSearchParams()));
      if(!compiled.ok)throw Error(compiled.error);
      expect(compiled.validation).toEqual([]);return compiled.source;
    };
    const original=run(source),recovered=build(source);
    expect(run(recovered)).toBe(original);
    expect(original).toContain("values\t8\tnumber 42\tword count\tmark ?\tother\tone\tnil\tthree\tnil");
    expect(recovered.match(/category\("/g)?.length??0).toBeGreaterThanOrEqual(3);
    // Same field/call population, but additional observations must remain
    // outside the restored region and an open argument tail remains open.
    const different=source.replace('category("?"),', '(function() observe("control") return category("?") end)(),')
                          .replace('local function category(value)','local function observe(x) print(x) end\nlocal function category(value)');
    const control=build(different),expected=run(different);
    expect(run(control)).toBe(expected);
    expect(expected).toContain("control\n");
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
