import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {replaceReferences} from "../src/analysis/Bindings.js";
import {decompile} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";

it("clones unchanged children and preserves ordinary own object keys during substitution",()=>{
  const occurrence={kind:"identifier",name:"old"}, shadow={kind:"identifier",name:"old"};
  const original={"kind":"opaque","exprs":[occurrence,shadow]};
  Object.defineProperty(original,"__proto__",{value:{tag:"metadata"},enumerable:true,configurable:true});
  const renamed={kind:"identifier",name:"fresh"};
  const output=replaceReferences(original,new Map([[occurrence,renamed]]));
  expect(output.exprs[0]).toBe(renamed);
  expect(output.exprs[1]).toEqual(shadow);
  expect(output.exprs[1]).not.toBe(shadow);
  expect(Object.getOwnPropertyDescriptor(output,"__proto__")?.value).toEqual({tag:"metadata"});
  expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
});

it.skipIf(!process.env.LUVEX_NATIVE_LUAU||!process.env.LUVEX_NATIVE_ROSETTA)(
  "retains repeated reads and fixed arguments below an open pack in a large function",()=>{
    const dir=mkdtempSync(join(tmpdir(),"luvex-index-lifetimes-"));
    try{
      const source=join(dir,"original.luau"),bytes=join(dir,"original.luauc"),out=join(dir,"rebuilt.luau");
      writeFileSync(source,`
local function makeEmitter(flag, tap, ...)
    local total=0
${Array.from({length:64},(_,n)=>`    tap(${n})`).join("\n")}
    repeat
        total+=1
        tap(total+total)
    until total==3
    local function last(...) return ... end
    local function emit(...) return table.pack(...) end
    if flag then
        return emit(total,total+total,last(...))
    else
        return emit(total+1,total+total,last(...))
    end
end
for _,choice in {false,true} do
    local log={}
    local p=makeEmitter(choice,function(n) log[#log+1]=n end,"tail",nil,8,nil)
    print(table.concat(log,","), p.n, table.unpack(p,1,p.n))
end
`);
      execFileSync(process.env.LUVEX_NATIVE_ROSETTA!,["compile",source,"--profile","O1g2","--output",bytes]);
      const image=readFileSync(bytes);
      const module=decodeBytecode(image,{opcodeEncoding:"official"}).module;
      expect(Math.max(...module.prototypes.map(p=>p.instructions.length))).toBeGreaterThan(128);
      const result=decompile(image,{opcodeEncoding:"official"});
      if(!result.ok)throw Error(result.error);
      writeFileSync(out,result.source);
      expect(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[out])).toEqual(execFileSync(process.env.LUVEX_NATIVE_LUAU!,[source]));
    }finally{
      rmSync(dir,{recursive:true,force:true});
    }
  });
