import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("keeps the original native callback return pack without an unnecessary callee fence",()=>{
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-open-callback-return-")),file=join(dir,"test.luau");
 const input=`local function forward(callback, x)
    return callback(x)
end
local function scalar(callback, x)
    return (callback(x))
end
local function target(callback)
    emit("open", forward(callback, 3))
    emit("single", scalar(callback, 4))
    return forward(callback, 5)
end
return target, forward, scalar
`;
 try{for(const g of [1,2]){
  const flags=["-O2","-g"+g,"--fflags=false"];
  const bytes=(s:string)=>{writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);};
  const openCalls=(b:Uint8Array)=>decodeBytecode(b,{opcodeEncoding:"official"}).module.prototypes
    .find(p=>p.debugName==="target")!.instructions.filter(op=>op.opcode===Opcode.CALL&&op.c===0).length;
  const run=(s:string)=>{
    writeFileSync(file,`local f=assert(loadstring(${JSON.stringify(s)},"subject"))
setfenv(f,setmetatable({emit=function(...)print(select("#",...), ...)end},{__index=getfenv()}))
local target=f()
local function callback(x) print("frame", x, debug.info(2,"n"));return x,nil,7,nil end
local result=table.pack(target(callback))
print("end",result.n,result[1],result[2],result[3],result[4])`);
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
  };
  const original=bytes(input),out=decompile(original,parseQueryOptions(new URLSearchParams()));
  if(!out.ok)throw Error(out.error);
  expect(out.validation).toEqual([]);
  expect(run(out.source)).toBe(run(input));
  expect(run(input)).toContain("end\t4\t5\tnil\t7\tnil");
  expect(openCalls(bytes(out.source))).toBe(openCalls(original));
  expect(out.source).toMatch(/return forward\(\w+, 5\)/);
 }}finally{rmSync(dir,{recursive:true,force:true});}
});
