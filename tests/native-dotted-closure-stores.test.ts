import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const read=(name:string)=>readFileSync(new URL("./fixtures/native-dotted-closure-stores/"+name,import.meta.url));
it("pins native dotted setters and the separately named table literal controls",()=>{
  for(const row of read("sha256.txt").toString().trim().split("\n")){
    const [sha,name]=row.split("  ");
    expect(createHash("sha256").update(read(name!)).digest("hex")).toBe(sha);
  }
});
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps anonymous stores anonymous in %s",profile=>{
  const output=decompile(read("fields-"+profile+".luauc"),{opcodeEncoding:"official"});
  if(!output.ok)throw Error(output.error);
  expect(output.validation).toEqual([]);
  expect(output.source).toMatch(/\.__tostring\s*=\s*function\(/);
  expect(output.source).toMatch(/\["end"\]\s*=/);
  const vm=process.env.LUVEX_NATIVE_LUAU;
  if(!vm)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-dotted-closure-stores-"));
  try{
    const path=join(dir,"probe.luau");
    const run=(source:string)=>{
      writeFileSync(path,`
local make=assert(loadstring(${JSON.stringify(source)}))()
local token,meta,fields,trace=make()
local other,_,otherFields=make()
assert(token~=other)
assert(meta==getmetatable(token) and tostring(token)=="token" and meta["end"]()=="reserved")
assert(fields.named()=="named" and fields.unnamed()=="unnamed")
assert(debug.info(meta.__tostring,"n")=="" and debug.info(meta["end"],"n")=="")
assert(debug.info(fields.named,"n")=="named" and debug.info(fields.unnamed,"n")=="")
assert(table.concat(trace,",")=="receiver,receiver,call")
print(table.concat(trace,","),debug.info(fields.named,"n"),fields.unnamed==otherFields.unnamed)
`);
      return execFileSync(vm,["-O"+profile[1],path],{encoding:"utf8",timeout:5000});
    };
    expect(run(output.source)).toBe(run(read("fields.luau").toString()));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
