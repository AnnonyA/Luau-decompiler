import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {nativeFormalTypes} from "../src/reconstruct/NativeFormalTypes.js";
import {decompile} from "../src/decompile.js";

const read=(f:string)=>readFileSync(new URL(`./fixtures/native-formal-structural/${f}`,import.meta.url));
const profiles=["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"] as const;
it("pins native structural formal fixtures",()=>{
  const rows=read("sha256.txt").toString().trim().split("\n");
  expect(rows).toHaveLength(6);
  for(const row of rows) {
    const [want,path]=row.split("  ");
    expect(createHash("sha256").update(read(path!)).digest("hex")).toBe(want);
  }
});
it.each(profiles)("renders actual formal tags, not nominal aliases, in %s",profile=>{
  const bytes=read(profile+".luauc");
  const {module}=decodeBytecode(bytes,{opcodeEncoding:"official"});
  const p=module.prototypes.find(p=>p.debugName==="formal");
  if(!p)throw new Error("missing original formal prototype");
  expect(nativeFormalTypes(p,module.typesVersion)).toEqual(["{ [any]: any }","(...any) -> ...any","vector","userdata","any","number?"]);
  const r=decompile(bytes,{opcodeEncoding:"official"});
  if(!r.ok)throw new Error(r.error);
  expect(r.validation).toEqual([]);
  expect(r.source).toMatch(/\w+: \{ \[any\]: any \}, \w+: \(\.\.\.any\) -> \.\.\.any, \w+: vector, \w+: userdata, \w+: any, \w+: number\?/);
});
