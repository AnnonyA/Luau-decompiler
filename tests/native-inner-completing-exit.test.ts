import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-inner-completing-exit/"+name,import.meta.url));
it("pins the raw inner loop completion and terminal exit fixture",()=>{
  const pinned=read("loops.O2g1+x4.luauc");
  expect(createHash("sha256").update(pinned).digest("hex")).toBe(read("sha256.txt").toString().split("  ")[0]);
  const rebuilt=decompile(pinned);
  if(!rebuilt.ok)throw Error(rebuilt.error);
  expect(rebuilt.validation).toEqual([]);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-inner-completing-exit-"));
  try{
    const file=join(dir,"loop.luau");
    for(const stop of [false,true]){
      writeFileSync(file,`
local chunk=assert(loadstring(${JSON.stringify(rebuilt.source)}))
setfenv(chunk,setmetatable({__rosetta=${stop}},{__index=getfenv()}))
chunk()
`);
      const output=execFileSync(vm,["-O2",file],{timeout:6000});
      expect(output).toEqual(read(stop?"terminal.stdout":"normal.stdout"));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
