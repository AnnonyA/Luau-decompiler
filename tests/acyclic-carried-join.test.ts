import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";

const compiler=process.env.LUVEX_NATIVE_COMPILE, vm=process.env.LUVEX_NATIVE_LUAU;
const fixture=`local function choose(dx, dy, first, width)
    local overlaps, run, nx, ny
    if first then
        run = width
        overlaps = true
    elseif eligible(width) then
        run = width + 1
        nx = 17
        ny = nil
        overlaps = false
    end
    if not run then return nil, "skipped", nil end
    local tx, ty
    if overlaps then
        if dx == 0 and dy == 0 then
            nx = revise(1)
            ny = revise(2)
            tx = nx + width
            ty = ny + width
        else
            local ok
            ok, nx, ny = dimensions(dx)
            if not ok then return nil, "early", nil end
            tx = dx * width
            ty = dy * width
        end
    else
        tx = dx + width
        ty = dy + width
    end
    return {tailMarker = report(nx, ny, tx, ty)}
end
observe(choose(0,0,true,2))
observe(choose(1,2,true,2))
observe(choose(2,2,true,2))
observe(choose(3,2,false,2))
observe(choose(3,2,false,-2))
`;

it.skipIf(!compiler||!vm)("joins an acyclic early-return split with a dominating carry and preserves nil, effects, and open capture controls",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-carried-join-")),file=join(dir,"run.luau");
  try{
    for(const opt of [0,1,2])for(const debug of [1,2]){
      const flags=["-O"+opt,"-g"+debug,"--fflags=false"];
      const decompileExact=(s:string)=>{
        writeFileSync(file,s);
        const bytes=execFileSync(compiler!,["--binary",...flags,file],{timeout:5000});
        const decoded=decompile(bytes,parseQueryOptions(new URLSearchParams()));
        if(!decoded.ok)throw Error(decoded.error);
        expect(decoded.validation).toEqual([]);
        return decoded.source;
      };
      const run=(s:string)=>{
        const host=[
          'local subject = assert(loadstring('+JSON.stringify(s)+', "subject"))',
          'local saved; local function values(...) print(select("#",...), ...) end',
          'local env = setmetatable({',
          ' eligible=function(n) print("eligible",n); return n>0 end,',
          ' revise=function(n) print("revise",n); return n+1,nil end,',
          ' dimensions=function(n) print("dimensions",n); if n==1 then return false,nil,nil end return true,nil,5 end,',
          ' report=function(...) values(...); return select("#",...) end,',
          ' keep=function(callback) saved=callback; values(saved()) end,',
          ' observe=function(first,...) if type(first)=="table" then print("table",first.tailMarker) else values(first,...) end if saved then values(saved()) end end,',
          '}, {__index=getfenv()})',
          'setfenv(subject,env); subject()',
        ].join("\n");
        writeFileSync(file,host);
        return execFileSync(vm!,[...flags,file],{encoding:"utf8",timeout:5000});
      };
      const restored=decompileExact(fixture);
      const fn=restored.match(/(?:local )?function choose\([^\n]+\n[\s\S]*?\nend/)?.[0];
      expect(fn).toBeDefined();
      expect(fn!.match(/tailMarker\s*=/g)).toHaveLength(1);
      expect(run(restored)).toBe(run(fixture));

      const captured=fixture.replace("    local tx, ty","    keep(function() return nx, nil, ny end)\n    local tx, ty");
      const capturedOut=decompileExact(captured);
      expect(run(capturedOut)).toBe(run(captured));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
