import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {Opcode} from "../src/decode/Opcode.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers an ordered decision region and preserves observable receiver lookups and frame",()=>{
 const fixture=[
  '--!optimize 2',
  'local switches = makeSwitches()',
  'local handlers = makeHandlers()',
  'local endpoints = makeEndpoints()',
  'local function choose()',
  '    if switches.force then return endpoints.primary end',
  '    if switches.ready then',
  '        local outcome = handlers:read("token")',
  '        if outcome and outcome.ok then return endpoints.primary end',
  '    end',
  '    return endpoints.standard',
  'end',
  'local function deliver(x)',
  '    return observe("p", choose(), x)',
  'end',
  'deliver(12)',
  'switches.force = true',
  'deliver(13)',
  'switches.force = false',
  'switches.ready = false',
  'deliver(14)',
  'observe("near", endpoints.standard, 15)',
  '',
 ].join("\n");
 const dir=mkdtempSync(join(tmpdir(),"luvex-native-decision-regions-")),file=join(dir,"run.luau");
 try{
  for(const debug of [1,2]){
   const flags=["-O2","-g"+debug,"--fflags=false"];
   const compile=(s:string)=>{
    writeFileSync(file,s);return execFileSync(compiler!,["--binary",...flags,file]);
   };
   const run=(s:string)=>{
    writeFileSync(file,[
      'local target = assert(loadstring('+JSON.stringify(s)+', "subject"))',
      'local env = setmetatable({',
      '  makeSwitches = function() return setmetatable({}, {__index=function(_, k) print("switch", k, debug.info(2, "n")); if k=="absent" then return nil end; return k=="ready" or k=="enabled" end}) end,',
      '  makeEndpoints = function() return {primary="fast", standard="slow"} end,',
      '  makeHandlers = function() return setmetatable({}, {__index=function(_, k) print("lookup", k, debug.info(2,"n")); return function(_, x) print("invoke", x, debug.info(2,"n")); if x=="ready" then return true end; return {ok=true} end end}) end,',
      '  observe = function(tag, value, x) print(tag, value, x); return x, nil end,',
      '}, {__index=getfenv()})',
      'setfenv(target, env)',
      'target()',
      '',
    ].join("\n"));
    return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
   };
   const original=compile(fixture),out=decompile(original,parseQueryOptions(new URLSearchParams()));
   if(!out.ok)throw Error(out.error);
   expect(out.validation).toEqual([]);
   expect(out.source.match(/\bchoose\(\)/g)?.length).toBeGreaterThanOrEqual(2);
   expect(out.source).toContain('("near",');
   expect(out.source.startsWith("--!optimize 2")).toBe(true);
   expect(run(out.source)).toBe(run(fixture));
   const ownerCalls=(b:Uint8Array)=>{
    const {module}=decodeBytecode(b,{opcodeEncoding:"official"});
    const handler=module.prototypes.find(p=>p.debugName==="deliver")!;
    return handler.instructions.filter(op=>op.opcode===Opcode.CALL).map(op=>[op.b,op.c]);
   };
   expect(ownerCalls(compile(out.source))).toEqual(ownerCalls(original));
   // The compiler may fold the retained helper's table fields but keep
   // live lookups in its inline copy. Those are not the same witness.
   const folded=fixture.replace("local endpoints = makeEndpoints()",'local endpoints = {primary="fast", standard="slow"}');
   const refused=decompile(compile(folded),parseQueryOptions(new URLSearchParams()));
   if(!refused.ok)throw Error(refused.error);
   expect(refused.source.match(/\bchoose\(\)/g)).toHaveLength(1);
   expect(run(refused.source)).toBe(run(folded));
   const concatenated=fixture
      .replaceAll("return endpoints.primary end", 'return endpoints.primary .. "/fast" end')
      .replaceAll("return endpoints.standard", 'return endpoints.standard .. "/slow"');
   const concatOut=decompile(compile(concatenated),parseQueryOptions(new URLSearchParams()));
   if(!concatOut.ok)throw Error(concatOut.error);
   expect(concatOut.source.match(/\bchoose\(\)/g)?.length).toBeGreaterThanOrEqual(2);
   expect(run(concatOut.source)).toBe(run(concatenated));
   const bool=`--!optimize 2
local switches = makeSwitches()
local handlers = makeHandlers()
local function ready()
    if switches.force == true then return true end
    return switches.enabled == true and handlers:read("ready") == true
end
local function act(x)
    local allow = ready()
    return observe(x, allow, 11)
end
act("checked")
switches.force = true
act("shortcut")
return nil, "done", nil
`;
   const booleans=decompile(compile(bool),parseQueryOptions(new URLSearchParams()));
   if(!booleans.ok)throw Error(booleans.error);
   expect(booleans.source.match(/\bready\(\)/g)?.length).toBeGreaterThanOrEqual(2);
   expect(run(booleans.source)).toBe(run(bool));
   const scalar=bool.replace('switches.enabled == true and handlers:read("ready") == true',
     'switches.absent and handlers:read("ready")');
   const scalarOut=decompile(compile(scalar),parseQueryOptions(new URLSearchParams()));
   if(!scalarOut.ok)throw Error(scalarOut.error);
   const scalarTrace=run(scalar);
   expect(scalarTrace).toContain("checked\tnil\t11");
   expect(run(scalarOut.source)).toBe(scalarTrace);
   const top=fixture.split("local function deliver")[0]+'observe("main", choose(), 16)\n';
   const topOut=decompile(compile(top),parseQueryOptions(new URLSearchParams()));
   if(!topOut.ok)throw Error(topOut.error);
   expect(topOut.source.match(/\bchoose\(\)/g)).toHaveLength(2);
   expect(run(topOut.source)).toBe(run(top));
   const parameterized=top.replace("local function choose()","local function choose(route)")
     .replaceAll("return endpoints.","return route.").replace('"main", choose(),','"main", choose(endpoints),');
   const reused=top.replace('observe("main", choose(), 16)',[
     'local route = endpoints.standard',
     'observe("before", route, 15)',
     'route = choose()',
     'observe("main", route, 16)',
   ].join("\n"));
   const reusedOut=decompile(compile(reused),parseQueryOptions(new URLSearchParams()));
   if(!reusedOut.ok)throw Error(reusedOut.error);
   expect(reusedOut.source.match(/\bchoose\(\)/g)).toHaveLength(2);
   expect(run(reusedOut.source)).toBe(run(reused));
   const paramOut=decompile(compile(parameterized),parseQueryOptions(new URLSearchParams()));
   if(!paramOut.ok)throw Error(paramOut.error);
   expect(paramOut.source.match(/\bchoose\(\w+\)/g)).toHaveLength(2);
   expect(run(paramOut.source)).toBe(run(parameterized));
   // Keep the first effect in the correct region even when it was
   // materialized before the inlined result declaration.
   const staged=top.replace('    if switches.force then return endpoints.primary end',
      '    local outcome = handlers:read("token")\n    if switches.force then return endpoints.primary end')
     .replace('        local outcome = handlers:read("token")\n','');
   const stagedOut=decompile(compile(staged),parseQueryOptions(new URLSearchParams()));
   if(!stagedOut.ok)throw Error(stagedOut.error);
   expect(stagedOut.source.match(/\bchoose\(\)/g)).toHaveLength(2);
   expect(run(stagedOut.source)).toBe(run(staged));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
