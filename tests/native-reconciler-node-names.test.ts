import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(file:string)=>readFileSync(new URL(`./fixtures/native-reconciler-node-names/${file}`,import.meta.url));
it("pins the reconciler producer and a same-named unrelated method",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,file]=row.split("  ");
    expect(createHash("sha256").update(read(file!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("recovers a node only from reconciler dataflow in %s",profile=>{
  const result=decompile(read(profile+".luauc"),{opcodeEncoding:"official"});if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  const [positive,negative]=result.source.split("local function negative");
  if(profile.endsWith("g1")){
    expect(positive).toContain("local node = reconciler.mountVirtualNode(");
    expect(negative).toContain("local mountVirtualNode = instrument.mountVirtualNode(");
  }else{
    expect(positive).toContain("local witness = reconciler.mountVirtualNode(");
    expect(negative).toContain("local witness = instrument.mountVirtualNode(");
  }
  const vm=process.env.LUVEX_NATIVE_LUAU;if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-reconciler-node-"));
  try{
    const path=join(dir,"native.luau");
    const execute=(src:string)=>{
      writeFileSync(path,`
local marker, other, renderer, element, parent = {},{},{},{},{}
local node, nonnode = {context=marker},{context=other}
local trace={}
local function factory(tag, expected)
    return function(r)
        assert(r==renderer)
        table.insert(trace,"construct:"..tag)
        return {mountVirtualNode=function(e,p,key)
            assert(e==element and p==parent and key=="Entry")
            table.insert(trace,"mount:"..tag)
            return expected
        end}
    end
end
local env=setmetatable({
    script={Parent={createReconciler=marker,createInstrument=other}},
    require=function(which)
        if which==marker then return factory("real",node) end
        assert(which==other);return factory("mock",nonnode)
    end,
},{__index=getfenv()})
local positive,negative=setfenv(assert(loadstring(${JSON.stringify(src)})),env)()
local a,b=positive(renderer,element,parent)
local c,d=negative(renderer,element,parent)
assert(a==marker and b==node and c==other and d==nonnode)
print(table.concat(trace,","))
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(execute(result.source)).toBe(execute(read("observations.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
