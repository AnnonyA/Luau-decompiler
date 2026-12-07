// Diagnostic only. Not used by the decompiler CLI or the benchmark.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [checkout, frozenBytecode, output] = process.argv.slice(2);
if (!checkout || !frozenBytecode || !output) {
  throw new Error("usage: node trace-stages.mjs <built checkout> <frozen.luauc> <output dir>");
}
const dist = resolve(checkout, "dist");
const entry = pathToFileURL(join(dist, "decompile.js")).href;
const { printLuau } = await import(pathToFileURL(join(dist, "print/LuauPrinter.js")).href);
const stages = [
  ["reconstruction", "const factories =", '{kind:"chunk",body:reconstructed.body}'],
  ["pre-cleanup", "const debugNames =", "raw"],
  ["cleanup", "const helpers =", "cleaned"],
  ["pre-recovery", "const scratch =", "scoped"],
  ["pre-tail-recovery", "const structured =", "guarded"],
  ["pre-print", "const printedSource =", "ast"],
];
const bytes = readFileSync(frozenBytecode);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const manifest = { inputSha256: hash(bytes), snapshots: {} };
const target = resolve(output);
mkdirSync(target, { recursive: true });

function save(name, source) {
  const file = name + ".luau";
  writeFileSync(join(target, file), source);
  manifest.snapshots[name] = { file, sha256: hash(source) };
}

const symbol = Symbol.for("luvex.diagnostic.trace-stages");
globalThis[symbol] = (stage, ast) => {
  // Stage snapshots can legitimately have unresolved closure boundaries or
  // more locals than the final source. Treat them as hints, never passes.
  try {
    save(stage, printLuau(ast, { indent: 4, upvalueComments: false, functionLineComments: false }));
  } catch (error) {
    manifest.snapshots[stage] = { error: String(error) };
  }
};
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== entry) return next(url, context);
    let source = readFileSync(new URL(url), "utf8");
    for (const [stage, marker, expression] of stages) {
      if (!source.includes(marker) || source.indexOf(marker) !== source.lastIndexOf(marker)) {
        throw new Error("expected exactly one stage marker: " + marker);
      }
      source = source.replace(marker,
        `globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(symbol))})](${JSON.stringify(stage)}, ${expression});\n${marker}`);
    }
    return { format: "module", shortCircuit: true, source };
  },
});

try {
  const { decompile } = await import(entry);
  const result = decompile(bytes);
  if (!result.ok) throw new Error(result.error);
  save("stock", result.source);
} finally {
  hooks.deregister();
  delete globalThis[symbol];
  writeFileSync(join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}
