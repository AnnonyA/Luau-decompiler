import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-call-scope/${file}`,import.meta.url));
it("pins complete native scope controls",()=>{
 for(const line of read("sha256.txt").toString().trim().split("\n")){
  const [sha,file]=line.split("  ");
  expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
 }
});
it.each(["O0g1","O0g2","O1g2","O2g2"])("keeps provider lifetime and observation in %s",profile=>{
 for(const kind of ["ended","retained"] as const){
  const result=decompile(read(`${kind}-${profile}.luauc`),{opcodeEncoding:"official"});
  if(!result.ok)throw Error("decompilation failed");
  expect(result.validation).toEqual([]);
  const closed=/^do\n\s+local provider = acquire\(\);?\n\s+\(?\w+\.install\)?\(provider\)\nend/m;
  if(kind==="ended"&&profile.endsWith("g2"))expect(result.source).toMatch(closed);
  else expect(result.source).not.toMatch(closed);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)continue;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-call-scope-"));
  try{
   const run=(src:string)=>{
    const file=join(dir,"test.luau");
    writeFileSync(file,`
local events, provider, answer = {}, {}, {}
local env = setmetatable({}, {__index=getfenv()})
env.acquire = function() table.insert(events,"acquire"); return provider end
env.service = setmetatable({}, {__index=function(_,k)
    assert(k=="install")
    table.insert(events,"lookup")
    return function(value)
        assert(value==provider)
        table.insert(events,"install")
    end
end})
env.observe = function(...)
    local args=table.pack(...)
    if ${kind==="ended"} then assert(args.n==0) else assert(args.n==1 and args[1]==provider) end
    table.insert(events,"observe")
    return answer,nil
end
local loaded=assert(loadstring(${JSON.stringify(src)}))
setfenv(loaded,env)
local out=table.pack(loaded())
assert(out.n==1 and out[1]==answer)
print(table.concat(events,","))
`);
    return execFileSync(vm,["-O0",file],{encoding:"utf8",timeout:5000});
   };
   expect(run(result.source)).toBe(run(read(kind+".luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
