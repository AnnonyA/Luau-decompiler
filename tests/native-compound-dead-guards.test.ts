import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
const program=`local count = 0
local function predicate(...)
    count += 1
    print("predicate", select("#", ...), ...)
    return true
end
local function packet() return nil, 7, nil end
local seed = 17
if not ("prefix" ~= "suffix") and predicate(not 0 or nil, seed) then
    local marker = seed * 31
    print("dormant-body", marker)
end
print("reachable", count, seed)
return count, nil, seed, nil
`;

it.skipIf(!compiler||!vm)("preserves a physically witnessed dormant compound guard without inventing an open argument packet",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-compound-dead-guards-")),path=join(dir,"program.luau");
  try{for(const opt of [0,1,2])for(const debug of [1,2]){
    const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
    const run=(source:string)=>{
      writeFileSync(path,`local a = table.pack(assert(loadstring(${JSON.stringify(source)}))()) print(a.n, table.unpack(a, 1, a.n))`);
      return execFileSync(vm!,[...flags,path],{encoding:"utf8",timeout:5000});
    };
    const replay=(source:string)=>{
      writeFileSync(path,source);
      const bytes=execFileSync(compiler!,["--binary",...flags,path]);
      const result=decompile(bytes,parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const observed=run(source);
      expect(run(result.source)).toBe(observed);
      return {source:result.source,observed,physical:result.disassembly.includes('"dormant-body"')};
    };
    const dormant=replay(program);
    expect(dormant.observed).toBe("reachable\t0\t17\n4\t0\tnil\t17\tnil\n");
    if(opt===0&&debug===2){
      expect(dormant.physical).toBe(true);
      expect(dormant.source).toContain('"dormant-body"');
      expect(dormant.source).toMatch(/"prefix" == "suffix" and predicate\(/);
    }
    if(!dormant.physical)expect(dormant.source).not.toContain('"dormant-body"');
    const open=replay(program.replace("predicate(not 0 or nil, seed)","predicate(packet())"));
    if(opt===0&&debug===2){
      expect(open.physical).toBe(true);
      expect(open.source).not.toContain('"dormant-body"');
    }
    const active=replay(program.replace('"prefix" ~= "suffix"','"prefix" ~= "prefix"')
      .replace("predicate(not 0 or nil, seed)","predicate(packet())"));
    expect(active.observed).toContain("predicate\t3\tnil\t7\tnil");
  }}finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("admits a dormant guard when the same physical register is captured only later",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-dormant-ref-lifetime-")),path=join(dir,"program.luau");
  const source=program.replace("return count, nil, seed, nil",`local later = 4
local function step()
    later += 1
    return later
end
print("steps",step(),step())
return count, nil, seed, nil`);
  try{for(const o of [0,1,2])for(const debug of [1,2]){
    const flags=["-O"+o,"-g"+debug,"--fflags=false"];
    const run=(s:string)=>{
      writeFileSync(path,s);
      return execFileSync(vm!,[...flags,path],{encoding:"utf8",timeout:5000});
    };
    writeFileSync(path,source);
    const binary=execFileSync(compiler!,["--binary",...flags,path]);
    const result=decompile(binary,parseQueryOptions(new URLSearchParams()));
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    expect(run(result.source)).toBe(run(source));
    expect(run(result.source)).toContain("steps\t5\t6");
    if(o===0&&debug===2){
      const root=result.module.prototypes[result.module.mainProtoId]!;
      const later=root.locals.find(local=>local.name==="later");
      const ref=root.instructions.find(op=>op.capture?.type===1&&op.capture.source===later?.register);
      const guard=root.instructions.find(op=>op.mnemonic==="JUMPIFNOTEQ");
      expect(later).toBeDefined();expect(ref).toBeDefined();expect(guard).toBeDefined();
      const captureRegister=later!.register;
      expect(root.instructions.some(op=>op.pc>guard!.pc&&op.pc<(guard!.jumpTarget??0)&&
        op.defs.includes(captureRegister))).toBe(true);
      expect(ref!.pc).toBeGreaterThan(guard!.jumpTarget!);
      expect(result.source).toContain('"dormant-body"');
    }
  }}finally{rmSync(dir,{recursive:true,force:true});}
});
