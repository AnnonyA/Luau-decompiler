import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=(opposite:boolean)=>[
  'local function formatPair(record)',
  '    return string.format("%g:%g", record.first, record.second)',
  'end',
  'local function build(n)',
  '    return setmetatable({}, {__index=function(_,key)',
  '        print("field", key, n, debug.info(2, "n"))',
  '        return if key == "first" then n else n+5',
  '    end})',
  'end',
  'local a,b=build(4),build(18)',
  opposite?'print(formatPair(a), (string.format("%g:%g", b.second, b.first)))':
    'print(formatPair(a), (formatPair(b)))',
  '',
].join("\n");
it.skipIf(!compiler||!vm)("recovers ordered physical projections while keeping an observable lookup frame",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-projection-")),file=join(dir,"run.luau");
  try{
    for(const debug of [1,2]){
      const flags=["-O2","-g"+debug,"--fflags=false"];
      const compile=(source:string)=>{
        writeFileSync(file,source);return execFileSync(compiler!,["--binary",...flags,file]);
      };
      const run=(source:string)=>{
        writeFileSync(file,source);return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const source=fixture(false),bytes=compile(source);
      const yes=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      const negative=fixture(true),no=decompile(compile(negative),parseQueryOptions(new URLSearchParams()));
      if(!yes.ok||!no.ok)throw Error("decompile failed");
      expect(yes.validation).toEqual([]);
      expect(yes.source).toContain("--!optimize 2");
      expect(yes.source.match(/\bformatPair\(/g)).toHaveLength(3);
      expect(run(yes.source)).toBe(run(source));
      expect(no.source).not.toContain("--!optimize 2");
      expect(run(no.source)).toBe(run(negative));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
