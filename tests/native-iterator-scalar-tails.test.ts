import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("recovers a sealed iterator-plus-scalar-tail helper without skipping lookups or closing a pack",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-iterator-scalar-tail-")),file=join(dir,"prog.luau");
 const source=`local function escape(s)
    if s == "" then return "empty" end
    return (s:transform("x", "y"))
end
local function segment(node, cells)
    if node.parent ~= nil then
        for _, entry in cells do
            if entry.node == node then return entry.segment end
        end
    end
    return escape(node.name)
end
local function path(node, cells)
    local out = {}
    while node do
        table.insert(out, 1, segment(node, cells))
        node = node.parent
    end
    return table.concat(out, "/")
end
return path,segment
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const compile=(text:string)=>{writeFileSync(file,text);return execFileSync(compiler!,["--binary",...flags,file]);};
  const run=(text:string)=>{
    writeFileSync(file,`local path,segment = assert(loadstring(${JSON.stringify(text)}, "subject"))()
local receiver=setmetatable({}, {__index=function(t,k)
 print("method lookup",k,debug.info(2,"n"))
 return function(self,a,b) print("method",a,b,debug.info(2,"n")); return a..b,nil,7,nil end
end})
local object={__index=function(t,k) print("field",k,debug.info(2,"n")); return t.data[k] end}
local root=setmetatable({data={name=""}},object)
local leaf=setmetatable({data={name=receiver,parent=root}},object)
local cells=setmetatable({items={{node=leaf,segment="known"}}}, {__iter=function(t)
 print("native iterator",debug.info(2,"n")); return next,t.items,nil
end})
print("hit",path(leaf,cells))
cells.items={}
print("miss",path(leaf,cells))
print("one",select("#",segment(leaf,cells)))`);
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  const decomp=(s:string)=>{
    const x=decompile(compile(s),parseQueryOptions(new URLSearchParams()));
    if(!x.ok)throw Error(x.error);
    expect(x.validation).toEqual([]);return x.source;
  };
  const actual=decomp(source),before=run(source);
  expect(run(actual)).toBe(before);
  expect(before).toContain("hit\tempty/known");
  expect(before).toContain("miss\tempty/xy");
  expect(before).toContain("one\t1");
  expect(actual.match(/segment\(\w+, \w+\)/g)?.length??0).toBe(2);
  const diff=source.replace('segment(node, cells))','segment(node, cells) .. "?")');
  expect(run(decomp(diff))).toBe(run(diff));
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
