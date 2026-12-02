import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers reversed spelling without reversing eager operand or metamethod evaluation",()=>{
 const source=[
  'local mt = { __lt = function(a,b) print("lt",a.id,b.id) return a.id < b.id end,',
  '    __le = function(a,b) print("le",a.id,b.id) return a.id <= b.id end }',
  'local a,b = setmetatable({id=1},mt), setmetatable({id=2},mt)',
  'local function mark(label, ...) print(label) return ... end',
  'print(mark("A", a) > mark("B", b), mark("C", a) >= mark("D", b))',
  'print(mark("E", a) < mark("F", b))',
  'print(not (mark("G", 0/0) >= mark("H", 1)))',
  'if mark("I", b) > mark("J", a) then print("branch") end',
  'local frozen = mark("K", a)',
  'print(mark("L", b) < frozen)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-compare-order-")),file=join(dir,"run.luau");
 try{
  for(const opt of [0,1,2]){
    const flags=["-O"+opt,"-g2","--fflags=false"];
    writeFileSync(file,source);
    const bytes=execFileSync(compiler!,["--binary",...flags,file]);
    const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    expect(result.source).toContain(" > ");
    expect(result.source).toContain(" >= ");
    expect(result.source).toContain(" < ");
    expect(result.source).toMatch(/local frozen\s*=/);
    const run=(s:string)=>{
      writeFileSync(file,s);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(source));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
