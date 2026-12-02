import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile,parseQueryOptions} from "../src/decompile.js";
const compiler=process.env.LUVEX_NATIVE_COMPILE,vm=process.env.LUVEX_NATIVE_LUAU;
it.skipIf(!compiler||!vm)("places an exact private catalog before an unrelated class; leaves a later or effectful allocation alone",()=>{
  const dir=mkdtempSync(join(tmpdir(),"luvex-closed-record-order-"));
  try{
    const a=join(dir,"input.luau"),b=join(dir,"run.luau");
    const host='function dynamic() print("dynamic"); return 3 end\nfunction check(o,rows) print(o:key(),o:data()); print(getmetatable(o).__index==getmetatable(o),rows.red~=rows.blue,rows.blue.kind) end\n';
    for(const opt of [0,1,2])for(const mode of ["early","late","dynamic"]){
      const flags=["-O"+opt,"-g1","--fflags=false"];
      const prior=mode!=="late";
      const start='local catalog={red={price='+(mode==="dynamic"?"dynamic()":"3")+',kind="hold"},blue={price=4,kind="open"}}';
      const source=[
        ...(prior?[start]:[]),'local Item = {}','Item.__index = Item',
        'function Item.new(x) return setmetatable({x=x},Item) end',
        'function Item:key() return self.x end',
        ...(prior?[]:[start]),
        'function Item:data() local v=catalog[self.x]; return v.price,v.kind,nil end',
        'check(Item.new("red"),catalog)','',
      ].join("\n");
      writeFileSync(a,source);
      const output=decompile(execFileSync(compiler!,["--binary",...flags,a]),parseQueryOptions(new URLSearchParams()));
      if(!output.ok)throw Error(output.error);
      expect(output.validation).toEqual([]);
      if(mode!=="dynamic"){
        const table=output.source.indexOf("red = {"),method=output.source.indexOf(".new(");
        expect(table>=0&&method>=0,"O"+opt+" "+output.source).toBe(true);
        expect(table<method,"O"+opt+" "+output.source).toBe(prior);
      }
      const run=(text:string)=>{
        writeFileSync(b,host+text);
        return execFileSync(vm!,[...flags,b],{encoding:"utf8",timeout:5000});
      };
      expect(run(output.source)).toBe(run(source));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
