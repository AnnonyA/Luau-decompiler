import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-shared-indexed-assign/${file}`,import.meta.url));
it("pins shared and separately authored indexed writes",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("preserves the native indexed write and lookup order in %s",profile=>{
  const out=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!out.ok)throw new Error(out.error);
  expect(out.validation).toEqual([]);
  const [shared,separate]=out.source.split("local function separate");
  expect(shared!.match(/:Mark\(/g)).toHaveLength(1);
  expect(separate!.match(/:Mark\(/g)).toHaveLength(2);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-shared-indexed-assign-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local shared,separate=assert(loadstring(${JSON.stringify(src)}))()
local sites, trace, token = {}, {}, {}
local function item(label,kind)
    return setmetatable({}, {__index=function(_,key)
        table.insert(trace,label..":"..key)
        if key=="Name" then return label end
        return function(_,want)
            table.insert(trace,want)
            if label=="broken" then error(token,0) end
            return kind==want
        end
    end})
end
local receiver=setmetatable({}, {__index=function(_,key)
    assert(key=="Mark")
    table.insert(trace,key)
    return function(self,label)
        table.insert(trace,label)
        table.insert(sites,debug.info(2,"l"))
        return label.."!", "unused"
    end
end})
local target=setmetatable({}, {__newindex=function(_,key,value)
    table.insert(trace,key.."="..value)
end})
local entries={item("A","first"),item("B","second"),item("C","other")}
local source={GetChildren=function() return entries end}
shared(source,receiver,target)
assert(#sites==2 and sites[1]==sites[2])
separate(source,receiver,target)
assert(#sites==4 and sites[3]~=sites[4])
entries={item("broken","first")}
local ok,err=pcall(shared,source,receiver,target)
assert(not ok and err==token and #sites==4)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(out.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
