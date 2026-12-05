import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { decompile } from "../src/decompile.js";

const fixture=(name:string)=>readFileSync(new URL(`./fixtures/native-record-preludes/${name}`,import.meta.url));
it.each(["O2g1","O2g2"])("recovers the native record and keeps callback identity in %s", profile=>{
  for(const kind of ["record","early","captured"]){
    const name=`${kind}-${profile}.luauc`, bytes=fixture(name);
    const sha=fixture("sha256.txt").toString().split("\n").find(l=>l.endsWith(name))!.split("  ")[0];
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
    const result=decompile(bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw Error(result.error);
    expect(result.validation).toEqual([]);
    if(kind==="record"){
      expect(result.source).toMatch(/local \w+ = \{\s+read = function\(\.\.\.\)/);
      expect(result.source).toMatch(/\(out\)\("record", \("abc"\):upper\(\),/);
    }
    if(kind==="early"&&profile==="O2g2") expect(result.source).toContain("local send = out");
    const vm=process.env.LUVEX_NATIVE_LUAU;
    if(!vm)continue;
    const dir=mkdtempSync(join(tmpdir(),"luvex-native-record-prelude-"));
    try{
      const file=join(dir,"test.luau");
      const run=(source:string,opt:string)=>{
        writeFileSync(file,`
local events={}
local held=nil
local function acquire() table.insert(events,"capture"); return 10 end
local function out(...)
  local label,upper,callback,count,tail=...
  assert(select("#",...)==5 and upper=="ABC" and tail==1)
  assert(type(callback)=="function" and callback(nil,7,nil)==(label=="captured" and 13 or 3))
  assert(count==(label=="captured" and 12 or 2))
  table.insert(events,label .. ":" .. debug.info(callback,"n") .. ":" .. tostring(held and rawequal(held,callback)))
  held=callback
end
local function run()
`+source+"\nend\nrun();run()\nprint(table.concat(events,','))\n");
        return execFileSync(vm,[opt,file],{encoding:"utf8",timeout:7000});
      };
      for(const opt of ["-O0","-O1","-O2"])
        expect(run(result.source,opt)).toBe(run(fixture(`${kind}.luau`).toString(),opt));
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
