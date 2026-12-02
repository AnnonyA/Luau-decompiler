import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("preserves native empty allocation and nested call order and leaves an originally late allocation late",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-allocation-order-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function getSink() print("resolve"); return function(...) print("call", select("#",...),...) end end\n'+
      'function formatArg() print("argument"); return 1,nil,3 end\nfunction finish(table) print(#table,table[1],table[4]) end\n';
    const call='local sink = getSink()\nsink(formatArg())\n';
    const init='local pool = {}\n';
    const rest='for j=1,4 do pool[j]=j*2 end\nfinish(pool)\n';
    for(const opt of [0,1])for(const early of [true,false]){
      const original=(early?init+call:call+init)+rest;
      const flags=["-O"+opt,"-g1","--fflags=false"];
      writeFileSync(a,original);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source.indexOf(" = {}")<result.source.indexOf("getSink()"),result.source).toBe(early);
      const run=(source:string)=>{
        writeFileSync(b,host+source);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(original));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("moves the exact first native table field ahead of unrelated closure sites, not across a dependency",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-module-order-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function barrier() print("barrier"); return 6 end\n'+
      'function check(record, wrapper, bump, pull) local f=record.run; print(f(2)); print(f==record.run, wrapper(3)); print(bump(4),pull(5)) end\n';
    for(const opt of [0,1,2])for(const late of [false,true]){
      const flags=["-O"+opt,"-g1","--fflags=false"];
      const text=[
        late?"local step = barrier()":"local step = 4", "local methods = {}",
        ...(late?[]:['methods.run = function(arg) return arg+step, nil, "done" end']),
        'local bump','bump = function(arg) return "bump", arg * 2 end',
        'local pull','pull = function(arg) return arg - 1 end',
        ...(late?['methods.run = function(arg) return arg+step, nil, bump(arg) end']:[]),
        'local function wrapper(arg) return methods.run(arg), bump(arg), pull(arg) end',
        'check(methods,wrapper,bump,pull)','',
      ].join("\n");
      writeFileSync(a,text);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      const field=late?result.source.indexOf(", nil, "):result.source.indexOf(".run = function");
      const prior=result.source.indexOf('return "bump"');
      expect(field,"O"+opt+"\n"+result.source).toBeGreaterThan(0);
      expect(prior,result.source).toBeGreaterThan(0);
      expect(field<prior,result.source).toBe(!late);
      const run=(source:string)=>{
        writeFileSync(b,host+source);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(text));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("preserves a native forward closure cell without splitting a normal initializer",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-forward-cell-"));
  try{
    const a=join(dir,"a.luau"),b=join(dir,"b.luau");
    const host='function check(first,second) print(first==second); print(first(3)); print(second(4)); print(debug.info(first,"n")) end\n';
    for(const debug of [1,2])for(const forward of [true,false]){
      const flags=["-O0","-g"+debug,"--fflags=false"];
      const original=["local state=7",forward?"local pick\npick=function(delta)":"local pick=function(delta)",
        "  state+=delta","  return state,nil,42","end","local function held() return pick end",
        "state+=20","check(held(),pick)",""].join("\n");
      writeFileSync(a,original);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),{opcodeEncoding:"official",runtimeContext:false});
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(/local (\w+)\n\1 = function/.test(result.source),result.source).toBe(forward);
      const run=(source:string)=>{
        writeFileSync(b,host+source);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(original));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
