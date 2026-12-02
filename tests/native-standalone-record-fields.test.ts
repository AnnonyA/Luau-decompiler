import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("restores named raw record closures, not a separately allocated helper",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-standalone-record-")),f=join(dir,"run.luau");
  try{
    const source=`local held = getValue()
local record = {
   left = function() return held end,
   right = function(p) return p, held, nil end,
}
observe(record.left, record.right, 3)
return record.left(), nil
`;
    const separate=source.replace("local record = {","local function helper() return held end\nlocal record = {")
      .replace("left = function() return held end","left = helper").replace("record.left, record.right, 3","record.left, record.right, 3, helper");
    const run=(s:string,flags:string[])=>{
      writeFileSync(f,`local target=assert(loadstring(${JSON.stringify(s)},"subject"))
local env={}
env.getValue=function()print("held");return 12 end
env.observe=function(a,b,p,shared)
  local pack=table.pack(b(p))
  print(debug.info(a,"n"),debug.info(b,"n"),a(),pack.n,pack[1],pack[2],pack[3],a==shared)
end
setfenv(target,setmetatable(env,{__index=getfenv()}))
local p=table.pack(target());print(p.n,p[1],p[2])
`);
      return execFileSync(vm!,[...flags,f],{encoding:"utf8",timeout:5000});
    };
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      for(const [input,inline] of [[source,true],[separate,false]] as const){
        writeFileSync(f,input);
        const b=execFileSync(compiler!,["--binary",...flags,f],{timeout:5000});
        const result=decompile(b,parseQueryOptions(new URLSearchParams()));
        if(!result.ok)throw Error(result.error);
        expect(result.validation).toEqual([]);
        if(opt===0&&inline){
          expect(result.source).toContain("left = function(");
          expect(result.source).toContain("right = function(");
        }
        if(!inline)expect(result.source).toContain("function helper(");
        expect(run(result.source,flags)).toBe(run(input,flags));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
