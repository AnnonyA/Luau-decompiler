import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const source=`local function verify(expected, value, label)
    if type(value) ~= expected then
        report(label .. ": " .. expected .. " got " .. tostring(value) .. "/" .. type(value))
    end
end
local function run(x, y)
    verify("number", x, "x")
    verify("string", y, "y")
    return x, y, nil
end
local function control(x)
    if type(x) ~= "number" then
        report("z" .. ": " .. "number" .. " got " .. tostring(x) .. "/" .. type(x))
    end
    return x
end
return run, control, verify
`;
it.skipIf(!compiler||!vm)("recovers an original inlined guard in a nested prototype without adding a native frame",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-nested-guards-")),file=join(dir,"run.luau");
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(input:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(input)},"subject"))
setfenv(f,setmetatable({report=function(msg) print("effect",msg,debug.info(2,"n")) end},{__index=getfenv()}))
local run,control,verify=f()
local a=table.pack(run(7,"ok")); print(a.n,a[1],a[2],a[3])
local b=table.pack(run("wrong",8)); print(b.n,b[1],b[2],b[3])
print("control",control(false))
verify("number","external","site")
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,source);
    const bytes=execFileSync(compiler!,["--binary",...flags,file]);
    const out=decompile(bytes,parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(source);
    expect(run(out.source)).toBe(before);
    expect(before).toContain("3\t7\tok\tnil");
    expect(before).toContain("effect\tx: number got wrong/string");
    expect(before).toContain("effect\tz: number got false/boolean");
    if(o===2&&g===2){
      expect(out.source).toContain("--!optimize 2");
      expect(out.source).toMatch(/verify\("number", x, "x"\)/);
      expect(out.source).toMatch(/verify\("string", y, "y"\)/);
      expect(out.source).not.toMatch(/verify\("number", x, "z"\)/);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("reassembles a complete original guard sequence without swallowing a distinct argument",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-guard-sequence-")),file=join(dir,"run.luau");
  const text=`local function verify(expected, value)
    if type(value) ~= expected then
        report(expected, value)
    end
end
local function pair(x, y)
    verify("number", x)
    verify("string", y)
end
local function run(x, y)
    pair(x, y)
    return x, y, nil
end
local function different(x, y)
    verify("number", x)
    verify("boolean", y)
    return x, y, nil
end
return run, different, pair
`;
  try{for(const o of [0,1,2])for(const g of [1,2]){
    const flags=["-O"+o,"-g"+g,"--fflags=false"];
    const run=(input:string)=>{
      writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(input)},"subject"))
setfenv(f,setmetatable({report=function(a,b) print("effect",a,b,debug.info(2,"n")) end},{__index=getfenv()}))
local run,different,pair=f()
local r=table.pack(run(false,5))
print("tuple",r.n,r[1],r[2],r[3])
different(7,"not boolean")
pair(false,5)
`);
      return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(file,text);
    const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
    if(!out.ok)throw Error(out.error);
    expect(out.validation).toEqual([]);
    const before=run(text);
    expect(run(out.source)).toBe(before);
    expect(before).toContain("tuple\t3\tfalse\t5\tnil");
    expect(before).toContain("effect\tboolean\tnot boolean");
    if(o===2&&g===2){
      expect(out.source).toMatch(/function run\(x, y\)\n\s+pair\(x, y\)/);
      expect(out.source).toMatch(/verify\("boolean", y\)/);
      // A caller's private cells can be reused later, but a captured cell
      // must still survive a callback that writes it inside the sequence.
      const modified=text.replace('    pair(x, y)\n    return x, y, nil',
        '    pair(x, y)\n    x = "changed"\n    y = false\n    return x, y, nil');
      writeFileSync(file,modified);
      const native=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
      if(!native.ok)throw Error(native.error);
      expect(native.validation).toEqual([]);
      expect(run(native.source)).toBe(run(modified));
      expect(native.source).toMatch(/function run\(x, y\)(?:: [^\n]+)?\n\s+pair\(x, y\)/);
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
