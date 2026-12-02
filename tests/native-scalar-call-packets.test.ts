import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=(sink:string)=>[
  "local receiver = {}",
  "local function wrap(obj)",
  '    return (obj:collect("key", function() return "callback" end))',
  "end",
  `function ${sink}(...)`,
  '    print("old", select("#", ...), ...)',
  "end",
  "local function changed(...)",
  '    print("new", select("#", ...), ...)',
  "end",
  "function receiver:collect(k, cb)",
  '    print("method", k, cb())',
  `    ${sink} = changed`,
  '    return k, nil, "discard"',
  "end",
  "local function input(...)",
  '    print("input", select("#", ...))',
  "    return ...",
  "end",
  `${sink}(wrap(input(receiver, nil, 31)), wrap(input(receiver, nil, 47)), wrap(input(receiver, nil, 99)))`,
  "",
].join("\n");

it.skipIf(!compiler||!vm)("recomposes a fixed native call packet without dropping the original callee snapshot",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-call-packets-")),file=join(dir,"run.luau");
  try{
    for(const debug of [1,2]){
      const flags=["-O2","-g"+debug,"--fflags=false"];
      const compile=(source:string)=>{
        writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
      };
      const run=(source:string)=>{
        writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const input=fixture("sink");
      const result=decompile(compile(input),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source).toContain("--!optimize 2");
      if(debug===2)expect(result.source).toMatch(/\bsink\(wrap\(/);
      const actual=run(result.source);
      expect(actual).toBe(run(input));
      expect(actual).toContain("old\t3\tkey\tkey\tkey");
      expect(actual).not.toContain("new\t3");
      const negative=fixture("rawequal");
      const fallback=decompile(compile(negative),parseQueryOptions(new URLSearchParams()));
      if(!fallback.ok)throw Error(fallback.error);
      expect(fallback.source).not.toMatch(/\brawequal\(wrap\(/);
      expect(run(fallback.source)).toBe(run(negative));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
