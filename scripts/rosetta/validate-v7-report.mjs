import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pins = {
  quick:          { hash: "c254516f31c18284", scheduled: 1296 },
  "hard-quick":   { hash: "8e196537574afa26", scheduled: 1296 },
  observed:       { hash: "db45f823b3b8c1af", scheduled: 1296 },
  spoof:          { hash: "500f375f1f0821dc", scheduled: 1296 },
  typed:          { hash: "950901c54c57d639", scheduled: 210 },
};
const [file, tier, engine] = process.argv.slice(2);
const pin = Object.hasOwn(pins, tier) ? pins[tier] : undefined;
assert(pin && file && engine, "expected a report, allowed tier, and exact engine version");
const report = JSON.parse(readFileSync(file, "utf8"));
assert.equal(report.format, "rosetta-result");
assert.equal(report.schema, 1);
assert.equal(report.luau, "0.747");
assert.deepEqual(report.suite, { name: "rosetta-7", tier, hash: pin.hash });
assert.equal(report.decompiler.version, engine);
assert.equal(report.private, undefined, "expected only the public suite");
assert.equal(report.profiles.length, 6);
assert.equal(new Set(report.profiles).size, 6);
assert.deepEqual(report.letters, {
  c: "recompile_failed", f: "decompile_failed", p: "pass",
  r: "refused", u: "unusable", w: "mismatch",
});
const counts = Object.fromEntries(Object.keys(report.letters).map(letter => [letter, 0]));
const sectionIds = new Set();
const testIds = new Set();
for (const section of report.sections) {
  assert(!sectionIds.has(section.id), "duplicate section");
  sectionIds.add(section.id);
  let passed = 0, eligible = 0;
  for (const test of section.tests) {
    const key = JSON.stringify([section.id, test.name]);
    assert(!testIds.has(key), "duplicate profile group");
    testIds.add(key);
    assert.equal(typeof test.results, "string");
    assert.equal(test.results.length, report.profiles.length);
    for (const letter of test.results) {
      assert(Object.hasOwn(counts, letter), "unknown verdict");
      counts[letter]++;
      if (letter === "p") passed++;
      if (letter !== "u") eligible++;
    }
  }
  assert.deepEqual(section.score, { passed, total: eligible });
}
assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), pin.scheduled);
for (const [letter, label] of Object.entries(report.letters))
  assert.equal(report.totals[label] ?? 0, counts[letter], `total disagrees: ${label}`);
const eligible = pin.scheduled - counts.u;
assert.deepEqual(report.score, { passed: counts.p, total: eligible });
assert(eligible > 0, "missing eligible comparisons");
console.log(`## Rosetta 7 ${tier}: ${counts.p}/${eligible} (${(100 * counts.p / eligible).toFixed(2)}%)`);
console.log(`\nEngine: \`${engine}\`. Suite hash: \`${pin.hash}\`.\n`);
console.log(`Mismatches: ${counts.w}; invalid output: ${counts.c}; refusals: ${counts.r}; decompile failures: ${counts.f}; unusable originals: ${counts.u}.`);
if (counts.p !== eligible) console.log("\nThis is a complete measurement, not an all-pass result.");
