import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-reconciler-next-element/"+name,import.meta.url));
it("pins the original bytecode and cross-reconciler control",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("names only the element used to update the same node in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [positive,negative]=result.source.split("local function negative");
  expect(negative).not.toContain("local newElement =");
  if(profile.endsWith("g1"))expect(positive).toContain("local newElement = createElement(");
  else expect(positive).toContain("local replacement = createElement(");
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const directory=mkdtempSync(join(tmpdir(),"luvex-native-reconciler-element-"));
  const target=join(directory,"native.luau");
  try{
    const run=(src:string)=>{
      writeFileSync(target,`
local marker, component, first, second = {}, {}, {}, {}
local factoryAsset, otherAsset, elementAsset = {}, {}, {}
local trace = {}
local function build(comp,props)
    assert(comp==component and (props==first or props==second))
    table.insert(trace,if props==first then "first" else "second")
    return {comp=comp,props=props}
end
local function factory(label)
    return function(renderer)
        assert(renderer==marker)
        table.insert(trace,label)
        return {
            mountVirtualNode=function(old,parent,key)
                assert(old.props==first and parent==nil)
                table.insert(trace,"mount:"..key)
                return {old=old,key=key}
            end,
            updateVirtualNode=function(node,e)
                assert(node.old.props==first and e.props==second and node.old~=e)
                table.insert(trace,"update:"..label)
                return node,e,nil,17,nil
            end,
        }
    end
end
local env=setmetatable({
  script={Parent={createElement=elementAsset,createReconciler=factoryAsset,createOtherReconciler=otherAsset}},
  require=function(asset)
     if asset==elementAsset then return build end
     return factory(if asset==factoryAsset then "real" else "other")
  end,
},{__index=getfenv()})
local a,b=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
for n,f in ipairs({a,b}) do
    local out=table.pack(f(marker,component,first,second))
    assert(out.n==5 and out[1].key==(if n==1 then "Entry" else "Other"))
    assert(out[2].props==second and out[3]==nil and out[4]==17 and out[5]==nil)
end
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],target],{encoding:"utf8",timeout:5000});
    };
    expect(run(result.source)).toBe(run(read("roster.luau").toString()));
  }finally{rmSync(directory,{recursive:true,force:true});}
});
