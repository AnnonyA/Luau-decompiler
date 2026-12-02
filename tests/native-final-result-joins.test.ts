import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.js";

const bytes=(name:string)=>readFileSync(new URL(`./fixtures/native-final-result-join/${name}`,import.meta.url));
const native=process.env.LUVEX_NATIVE_LUAU;
it("pins every compiler profile of the conditional result join",()=>{
  for(const line of bytes("sha256.txt").toString().trim().split("\n")){
    const [hash,file]=line.split("  ");
    expect(createHash("sha256").update(bytes(file!)).digest("hex")).toBe(hash);
  }
});
it.each([0,1,2].flatMap(o=>[1,2].map(g=>({o,g}))))("joins only the compiler-created identical result at O$o g$g",({o,g})=>{
  const r=decompile(bytes(`O${o}g${g}.luauc`),{opcodeEncoding:"official"});
  if(!r.ok)throw Error(r.error);
  expect(r.validation).toEqual([]);
  const body=(name:string)=>r.source.split(`local function ${name}(`)[1]!.split("\nend")[0]!;
  expect(body("updateResult").match(/\breturn\b/g)).toHaveLength(1);
  expect(body("distinctResult").match(/\breturn\b/g)).toHaveLength(2);
  expect(body("explicitResult").match(/\breturn\b/g)).toHaveLength(2);
  if(!native)return;
  const dir=mkdtempSync(join(tmpdir(),"luvex-native-final-join-"));
  try{
    writeFileSync(join(dir,"run.luau"),bytes("run.luau"));
    const run=(subject:Buffer|string)=>{
      writeFileSync(join(dir,"subject.luau"),subject);
      return execFileSync(native,[`-O${o}`,`-g${g}`,join(dir,"run.luau")],{encoding:"utf8",timeout:5000});
    };
    const original=run(bytes("original.luau"));
    expect(original).toBe("true\t5\ntrue\tfalse\ntrue\t6\none=4/other/one=5\n");
    expect(run(r.source)).toBe(original);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
