import {readFileSync, mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {expect, it} from "vitest";
import {decompile} from "../src/decompile.ts";

const source = new URL("./fixtures/weak-result-lifetimes/inline.luau", import.meta.url);
const native = process.env.LUVEX_NATIVE_LUAU;
it.each([0,1,2].flatMap(o => [1,2].map(g => ({o,g}))))(
  "restores a weak result's lifetime but respects an escaping closure in O$o/g$g", ({o,g}) => {
    const fixed = decompile(readFileSync(new URL(`./fixtures/weak-result-lifetimes/O${o}g${g}.luauc`, import.meta.url)));
    if (!fixed.ok) throw new Error(fixed.error);
    expect(fixed.validation).toEqual([]);
    if (o===2) {
      // No strong value should be live across the original fixed-frame call.
      expect(fixed.source).toMatch(/do\n\s+local \w+ = \w+\(\)[\s\S]*?\.value = \w+[\s\S]*?= collectgarbage\n\s+end\n\s+\w+\("collect"\)/);
    }
    if (!native) return;
    const dir=mkdtempSync(join(tmpdir(),"luvex-weak-lifetime-"));
    try {
      const orig=join(dir,"original.luau"), rebuilt=join(dir,"rebuilt.luau");
      writeFileSync(orig, readFileSync(source));
      writeFileSync(rebuilt, fixed.source);
      for (const path of [orig,rebuilt]) {
        const r=spawnSync(native,[`-O${o}`,`-g${g}`,path],{encoding:"utf8",timeout:5000});
        expect(r.status,r.stderr).toBe(0);
        expect(r.stdout).toBe("table\ntrue\nfalse\ntable\n");
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  },
);
