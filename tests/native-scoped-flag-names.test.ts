import {readFileSync} from "node:fs";
import {it,expect} from "vitest";
import {decompile} from "../src/decompile.js";

const inputs=new URL("./fixtures/native-stable-guard-ladders/",import.meta.url);
it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])("keeps only the exact joined boolean names at %s",profile=>{
  const bytes=readFileSync(new URL(profile+".luauc",inputs));
  const result=decompile(bytes,{opcodeEncoding:"official"});
  if(!result.ok)throw new Error(result.error);
  expect(result.validation).toEqual([]);
  if(profile.endsWith("g2")){
    expect(result.source).toContain("local inbound = type(incoming)");
    expect(result.source).toContain("local outbound = type(outgoing)");
    expect(result.source).toContain("if inbound and outbound then");
    expect(result.source).toContain("elseif inbound then");
    expect(result.source).toContain("elseif outbound then");
  }else{
    expect(result.source).not.toMatch(/local (inbound|outbound) =/);
    expect(result.source).toMatch(/if result\w* and result\w* then/);
  }
});
