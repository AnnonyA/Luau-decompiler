// Read-only audit of the edited branch sites. Input files are already frozen;
// no source, compiler, benchmark settings, or execution is needed.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [checkout, ...files] = process.argv.slice(2);
if (!checkout || !files.length) {
  throw new Error("usage: node numeric-entry-census.mjs <built checkout> <frozen.luauc>...");
}
const uri = (file) => pathToFileURL(join(resolve(checkout), "dist", file)).href;
const entry = uri("decode/ShareEquivalentNumericEntry.js");
const symbol = Symbol.for("luvex.diagnostic.numeric-entry-census");
let matches = [];
globalThis[symbol] = (before, after) => {
  if (before === after) return;
  const target = new Map(before.instructions.map(i => [i.pc, i.originalPc ?? i.pc]));
  for (const i of before.instructions) {
    if (before.code[i.pc] === after.code[i.pc]) continue;
    const rewritten = after.instructions.find(op => op.pc === i.pc);
    matches.push({ proto: before.id, selectorPc: i.originalPc ?? i.pc,
      hotPc: target.get(rewritten?.jumpTarget) });
  }
};

const hooks = registerHooks({
  load(url, context, next) {
    if (url !== entry) return next(url, context);
    return { format: "module", shortCircuit: true,
      source: `import { shareEquivalentNumericEntry as original } from ${JSON.stringify(entry+"?unmodified")};
        export function shareEquivalentNumericEntry(proto) {
          const result = original(proto);
          globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(symbol))})](proto, result);
          return result;
        }`,
    };
  },
});

try {
  const { decodeOnly } = await import(uri("decompile.js"));
  const { normalizeControlFlow } = await import(uri("decode/NormalizeControlFlow.js"));
  for (const file of files) {
    const bytes = readFileSync(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    matches = [];
    try {
      normalizeControlFlow(decodeOnly(bytes).module);
      console.log(JSON.stringify({ sha256, matches }));
    } catch (error) {
      console.log(JSON.stringify({ sha256, error: String(error) }));
    }
  }
} finally {
  hooks.deregister();
  delete globalThis[symbol];
}
