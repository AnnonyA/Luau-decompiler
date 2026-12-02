import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("recovers a single-body lazy guard chain and preserves every original lookup and effect",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-guard-spine-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function execute(run) for mask=0,15 do local signal=setmetatable({}, {__index=function(_,k) print(k); return k=="a" and mask%2==1 or k=="b" and math.floor(mask/2)%2==1 or k=="c" and math.floor(mask/4)%2==1 or k=="d" and math.floor(mask/8)%2==1 end}); run(signal) end end\n';
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"], source=[
        'local function check(signal)',
        ' if signal.a or (signal.b and signal.c and signal.d) then',
        '   print("taken")',
        ' end',
        ' print("follow")',
        'end',
        'execute(check)',
        '',
      ].join("\n");
      writeFileSync(a,source);
      const output=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!output.ok)throw Error(output.error);
      expect(output.validation).toEqual([]);
      expect(output.source.match(/"taken"/g)?.length,output.source).toBe(1);
      const run=(text:string)=>{
        writeFileSync(b,host+text);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:6000});
      };
      expect(run(output.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("leaves two separately observable branch destinations separate",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-guard-spine-fallback-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const source='local function check(v)\n if v.a then print("alpha") elseif v.b and v.c then print("beta") else print("gamma") end\nend\ncheck({a=true});check({b=true,c=true});check({b=true,c=false})\n';
    const flags=["-O0","-g1","--fflags=false"];
    writeFileSync(a,source);
    const output=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
    if(!output.ok)throw Error(output.error);
    expect(output.validation).toEqual([]);
    writeFileSync(b,output.source);
    expect(execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:6000})).toBe("alpha\nbeta\ngamma\n");
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it.skipIf(!compiler||!vm)("keeps a nonempty alternate single and each dependent lookup lazy",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-guard-pair-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const source=[
     'local function check(opts,n)',
     ' if opts and opts.skip and opts.skip[n .. "*"] then',
     '   print("selected")',
     ' else',
     '   print("otherwise")',
     ' end',
     ' print("follow")',
     'end',
     'exercise(check)',
     '',
    ].join("\n");
    const host='function exercise(fn) fn(nil,"x"); local skip=setmetatable({}, {__index=function(_,k) print(k); return k=="x*" end}); local obj=setmetatable({}, {__index=function(_,k) print(k); return skip end}); fn(obj,"x"); fn(obj,"y") end\n';
    for(const opt of [0,1,2])for(const dbg of [1,2]){
      const flags=["-O"+opt,"-g"+dbg,"--fflags=false"];
      writeFileSync(a,source);
      const result=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!result.ok)throw Error(result.error);
      expect(result.validation).toEqual([]);
      expect(result.source.match(/"otherwise"/g)?.length,result.source).toBe(1);
      const run=(text:string)=>{
        writeFileSync(b,host+text);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(result.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
