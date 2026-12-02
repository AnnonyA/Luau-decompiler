import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("retains physical overwritten hash slots and mixed keyed/list effects",()=>{
  const source=[
    'local function mark(...)',
    '    print("written", select("#", ...), ...)',
    '    return ...',
    'end',
    'local function trace(t)',
    '    for k,v in next,t do print(type(k), k, v) end',
    '    return t',
    'end',
    'local t = trace({x = "marker", [true] = 1, [2] = (mark("old", nil, "ignored")), 0, "new", (mark("tail", nil))})',
    'local u = trace({["hidden"] = 7, [true] = math.huge, [true] = false, [2] = "second", 0})',
    'local w = trace({x = 9, [true] = 3, [2] = "explicit", 0, "final", mark("a", nil, "c")})',
    'local distinct = trace({x = 9, [false] = 3, [7] = "explicit", 0, "final", mark("a", nil, "c")})',
    'print(t[2],u[true],w[3],w[4],w[5],#w,distinct[7],distinct[false])',
    '',
  ].join("\n");
  const dir=mkdtempSync(join(tmpdir(),"luvex-overwritten-writes-")),file=join(dir,"run.luau");
  try {
    for(const opt of [0,1,2]){
      const flags=["-O"+opt,"-g2","--fflags=false"];
      writeFileSync(file,source);
      const bytes=execFileSync(compiler!,["--binary",...flags,file]);
      const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source.match(/\[true\]\s*=/g)).toHaveLength(4);
      expect(result.source.match(/\[7\]\s*=/g)).toHaveLength(1);
      const run=(content:string)=>{
        writeFileSync(file,content);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
