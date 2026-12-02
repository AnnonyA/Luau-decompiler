import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {printLuau} from "../src/print/LuauPrinter.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores a native open call only when a wide exit belongs to the actual callee",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-wide-")),file=join(dir,"run.luau");
  try{
    const mixed=`local function result(flag)
    mark("result")
    if flag then
        return "wide", nil, 7, nil
    end
    return "narrow"
end
local flag = ...
return result(flag)
`;
    const wrongOwner=`local function result(flag)
    local function unrelated()
        return "wide", nil, 7, nil
    end
    mark("result")
    stash(unrelated)
    return "one"
end
local flag = ...
return result(flag)
`;
    const runner=(s:string)=>`local subject=assert(loadstring(${JSON.stringify(s)},"subject"))
local function mark(n)
    print(n, debug.info(2,"f") ~= subject)
end
local function stash(f)
    local p=table.pack(f())
    print("callback", p.n, p[1], p[2], p[3], p[4])
end
setfenv(subject,setmetatable({mark=mark,stash=stash},{__index=getfenv()}))
for _,flag in {false,true} do
    local p=table.pack(subject(flag))
    print("out",p.n,p[1],p[2],p[3],p[4])
end
`;
    for(const optimization of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+optimization,"-g"+debug,"--fflags=false"];
      const run=(text:string)=>{
        writeFileSync(file,runner(text));
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      for(const [source,wide] of [[mixed,true],[wrongOwner,false]] as const){
        writeFileSync(file,source);
        const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        if(optimization===0&&debug===2){
          // The standalone AST printer has no compiler-mode proof; the
          // nested callback's wide result must not relax its fence.
          const conservative=printLuau(result.ast);
          expect(/return result\(/.test(conservative)).toBe(wide);
          if(!wide)expect(conservative).toContain("return (true and result)(");
        }
        expect(run(result.source)).toBe(run(source));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
