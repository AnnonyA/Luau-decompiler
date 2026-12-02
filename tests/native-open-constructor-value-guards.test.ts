import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps guarded record fields with their own open constructor tail",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-open-constructor-guard-")),f=join(dir,"run.luau");
  try{
    const source=`local function rest()
    print("begin", 7)
    return nil, 2, 3, nil
end
local before = false and -supplied()
local record = {
    first = nil or false,
    second = false or nil,
    [1 and "key" or "bad"] = 0 and "truthy",
    rest() or "default",
    rest(),
}
print(record.first, record.second, record.key, record[1], record[2], record[3], record[4], record[5])
return before,record.first,record.key,nil
`;
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      writeFileSync(f,source);
      const raw=execFileSync(compiler!,["--binary",...flags,f],{timeout:5000});
      const actual=decompile(raw,parseQueryOptions(new URLSearchParams()));
      if(!actual.ok)throw Error(actual.error);
      expect(actual.validation).toEqual([]);
      function run(s:string){writeFileSync(f,s);
        return execFileSync(vm!,[...flags,f],{encoding:"utf8",timeout:5000});}
      expect(run(actual.source)).toBe(run(source));
      expect(run(actual.source)).toContain("false\tnil\ttruthy\tdefault\tnil\t2\t3\tnil");
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
