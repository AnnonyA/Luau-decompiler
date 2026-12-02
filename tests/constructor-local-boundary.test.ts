import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";
import {abc,ad,compile,Opcode,proto,strings} from "./helpers.ts";

it.each([0,1,2])("recovers a named initializer only where debug info proves it (O%s)",o=>{
  for (const g of [1,2]){
    const file=new URL(`./fixtures/constructor-local-boundary/O${o}g${g}.luauc`,import.meta.url);
    const r=decompile(readFileSync(file));
    if (!r.ok) throw new Error(r.error);
    expect(r.validation).toEqual([]);
    if (g===1) expect(r.source).not.toMatch(/local (?:Handlers|Values)\b/);
    else {
      expect(r.source).toMatch(/local Handlers\b/);
      if (o>0) expect(r.source).toMatch(/local Values\b/);
    }
  }
});

it("does not borrow a later debug name across a published table or slot overwrite",()=>{
  const r=decompile(compile(proto({numParams:1,maxStackSize:4,constants:strings("published","marker"),
    locals:[{name:"later",startPc:9,endPc:10,register:1}],
    instructions:[
      abc(Opcode.NEWTABLE,1),0,
      abc(Opcode.SETGLOBAL,1),0, // table leaves the local constructor scope
      abc(Opcode.NEWTABLE,1),0,  // unrelated table reuses the physical slot
      ad(Opcode.LOADN,2,17),
      abc(Opcode.SETTABLEKS,2,1),1,
      abc(Opcode.RETURN,1,2),
    ],
  })));
  if(!r.ok)throw new Error(r.error);
  expect(r.source).toContain("published = {}");
  expect(r.source).toContain("local later = { marker = 17 }");
  expect(r.source).not.toMatch(/published = later\b/);
  expect(r.validation).toEqual([]);
});
