import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;

it.skipIf(!compiler||!vm)("matches a constant-backed equality only for its exact private native record",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-sealed-numeric-records-")),file=join(dir,"run.luau");
 const subject=`local labels={first=1,second=5,third=9}
local states={ready=51,done=63}
local function accepts(data, field)
    if type(data) == "table" then
        local label = data.label
        if label == labels.first or label == labels.second or label == labels.third then
            return true
        end
    end
    if field == states.ready or field == states.done then return true end
    return false
end
local function client(state)
    if state==nil then return nil end
    if not accepts(state.data, state.more and state.more.key) then
        return nil
    end
    return state.amount
end
return client,accepts
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const run=(code:string)=>{
   writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(code)},"source"))
local client,accepts,labels=f()
local mt={__index=function(t,k)print("read",t.name,k,debug.info(2,"n"));return t.value[k]end}
local function box(name,v)return setmetatable({name=name,value=v},mt)end
local a=box("a",{data=box("label",{label=5}),amount=11})
local b=box("b",{data=false,more=box("more",{key=63}),amount=22})
local c=box("c",{data=box("label2",{label=9}),amount=33})
print(client(a),client(b),client(nil),client(c))
if labels then labels.third=101 end
print("direct",accepts({label=9},nil),accepts({label=101},nil))
print("client",client(c))`);
   return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  const rebuild=(code:string)=>{
   writeFileSync(file,code);
   const out=decompile(execFileSync(compiler!,["--binary",...flags,file]),parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   return out.source;
  };
  const stable=run(subject),recovered=rebuild(subject);
  expect(run(recovered)).toBe(stable);
  expect(recovered.match(/\baccepts\(/g)?.length??0).toBeGreaterThanOrEqual(2);
  expect(stable).toContain("direct\ttrue\tfalse");
  const escaped=subject.replace('return client,accepts','return client,accepts,labels');
  expect(run(rebuild(escaped))).toBe(run(escaped));
  expect(run(escaped)).toContain("direct\tfalse\ttrue");
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
