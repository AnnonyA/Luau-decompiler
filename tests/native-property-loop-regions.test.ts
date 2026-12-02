import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const head=`--!optimize 2
local function contains(cursor, key)
    while cursor ~= nil do
        if cursor.item == key then
            return true
        end
        cursor = cursor.next
    end
    return false
end
`;
const tail=`
local data, wanted = makeItems()
observe(choose(data,wanted))
observe(choose(nil,wanted))
`;
const candidate=head+`local function choose(start, wanted)
    if start ~= nil and contains(start, wanted) then
        return "hit"
    end
    return "miss"
end
`+tail;
const negative=head+`local function choose(start, wanted)
    if start ~= nil then
        local cursor = start
        local found = false
        while cursor ~= nil do
            if cursor.other == wanted then
                found = true
                break
            end
            cursor = cursor.next
        end
        return if found then "hit" else "miss"
    end
    return "miss"
end
`+tail;
it.skipIf(!compiler||!vm)("restores only the exact native property loop with the same comparison, fields, exits and frame",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-property-loop-")),file=join(dir,"run.luau");
  try{for(const debug of [1,2]){
    const flags=["-O2","-g"+debug,"--fflags=false"];
    const compile=(s:string)=>{
      writeFileSync(file,s);
      const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
      const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      return result.source;
    };
    const run=(s:string)=>{
      writeFileSync(file,[
        'local target = assert(loadstring('+JSON.stringify(s)+', "target"))',
        'local meta = {__eq=function(a,b) print("compare", a.n, b.n, debug.info(2, "n")); return a.n == b.n end}',
        'local function cell(n) return setmetatable({n=n},meta) end',
        'local function node(n,nextItem) return setmetatable({}, {__index=function(_, field)',
        '  print("get", n, field, debug.info(2, "n")); if field=="next" then return nextItem end',
        '  return cell(if field=="item" then n else n+10)',
        'end}) end',
        'setfenv(target, setmetatable({makeItems=function() return node(1,node(2,node(3,nil))),cell(2) end,',
        'observe=function(...) print(select("#",...), ...) end}, {__index=getfenv()}))',
        'target()',
      ].join("\n"));
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    const positive=compile(candidate);
    expect(positive.match(/local function choose\([^\n]+\n[\s\S]*?\nend/)?.[0]).toMatch(/\bcontains\(/);
    expect(run(positive)).toBe(run(candidate));
    const literal=candidate.replace("contains(start, wanted)",'contains(start, "wanted")');
    const literalResult=compile(literal);
    const literalBody=literalResult.match(/local function choose\([^\n]+\n[\s\S]*?\nend/)?.[0];
    expect(literalBody).toMatch(/contains\([a-zA-Z_][a-zA-Z0-9_]*, "wanted"\)/);
    expect(run(literalResult)).toBe(run(literal));
    const refused=compile(negative);
    expect(refused.match(/local function choose\([^\n]+\n[\s\S]*?\nend/)?.[0]).not.toMatch(/\bcontains\(/);
    expect(refused).toContain(".other");
    expect(run(refused)).toBe(run(negative));
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("a traversal with a reconstructed normal-exit flag keeps its distinct output slot",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-property-latch-")),file=join(dir,"run.luau");
  const source=head+`local tree = makeTree()
local function check(start, key)
    local found = start ~= nil
    if found and contains(start, key) then
        return "in " .. key
    end
    return "out " .. key
end
observe(check(tree,"yes"),check(tree,"absent"),check(nil,"nil"))
`;
  try{for(const g of [1,2]){
    const flags=["-O2","-g"+g,"--fflags=false"];
    const run=(code:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"tree"))
local function item(k,p)
 return setmetatable({}, {__index=function(_,field)
   print("get",k,field,debug.info(2,"n"))
   if field=="next" then return p end
   if field=="item" then return k end
   return "other"
 end})
end
setfenv(f,setmetatable({makeTree=function()return item("first",item("yes",nil))end,
 observe=function(...)print("observed",...)end},{__index=getfenv()}))
f()`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,source);
    const result=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    const expected=run(source);
    expect(run(result.source)).toBe(expected);
    expect(expected).toContain("observed\tin yes\tout absent\tout nil");
    expect(result.source).toMatch(/contains\(\w+, "absent"\)/);
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
