import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {decompile} from "../src/decompile.ts";
import {analyzeBindings} from "../src/analysis/Bindings.ts";

it.each([0,1,2])("uses constructor names at the exact debug allocation boundary (O%s)", o=>{
  for (const g of [1,2]) {
    const r=decompile(readFileSync(new URL(`./fixtures/pending-table-names/O${o}g${g}.luauc`,import.meta.url)));
    if(!r.ok)throw new Error(r.error);
    const last=r.ast.body.statements.at(-1);
    if(last?.kind!=="return")throw new Error("missing exported tables");
    expect(last.values).toHaveLength(2);
    const {bindings}=analyzeBindings(r.ast.body);
    const [first,second]=last.values.map(v=>bindings.find(b=>b.reads.some(x=>x.node===v)));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toBe(second);
    expect(second?.name).not.toBe("Scratch");
    if(g===2)expect([first?.name,second?.name]).toEqual(["Class","Subclass"]);
    else expect([first?.name,second?.name]).not.toContain("Class");
  }
});
