import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-diagnostic/${file}`,import.meta.url));
it("pins both shared and authored distinct native diagnostics",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves diagnostics, single-result evaluation, and success in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,distinct]=out.source.split("local function independent");
  expect(shared!.match(/"lookup"/g)).toHaveLength(1);
  expect(distinct!.match(/"lookup"/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-diagnostic-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local shared,independent=assert(loadstring(${JSON.stringify(src)}))()
local trace,sites={},{}
local token={}
local handler=function() end
local function fail() table.insert(trace,"throw"); error(token,0) end
local function wrong() table.insert(trace,"wrong"); return false end
local function correct() table.insert(trace,"correct"); return token end
local function inspect() table.insert(trace,"inspect"); return "value",nil,3 end
local function notify(label,...)
    local args=table.pack(...)
    assert(args.n==2 and args[1]==nil)
    if label=="lookup" then
        assert(args[2]=="value")
        table.insert(sites,debug.info(2,"l"))
    else
        assert(label=="handler" and args[2]==5)
    end
    table.insert(trace,label)
end
local function done(val,fn)
    assert(val==token and fn==handler)
    table.insert(trace,"done")
end
shared(fail,inspect,handler,notify,done)
shared(wrong,inspect,handler,notify,done)
shared(correct,inspect,false,notify,done)
shared(correct,inspect,handler,notify,done)
assert(#sites==2 and sites[1]==sites[2])
independent(fail,inspect,handler,notify,done)
independent(wrong,inspect,handler,notify,done)
assert(#sites==4 and sites[3]~=sites[4])
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
