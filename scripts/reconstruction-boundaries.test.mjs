import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSemanticProfile } from "./bench-semantic.mjs";

// A scalar choice in the middle of a list, followed by an open result pack.
// Both the nil holes and the order of the two calls are observable.
const choices = `
local function build(flag)
    local trace = ""
    local function get(label, ...)
        trace ..= label
        return ...
    end
    local t = { stamp = 42, tag = false, get("a", flag) or "fallback", get("b", nil, 9, nil, 11) }
    return trace, t.stamp, t.tag, t[1], t[2], t[3], t[4], t[5]
end
local function choose(a, b)
    return (a or not b) and true
end
print(build(false))
print(build(0))
print(choose("text", 0), choose(false, true), choose(nil, nil))
`;

const captures = `
local readers = {}
for batch = 1, 3 do
    local balance = batch * 10
    local function deposit(amount)
        balance += amount
        return balance
    end
    for step = 1, 3 do
        if step % 2 == 1 then deposit(step) else balance -= step end
        if balance > 200 then break end
    end
    print(balance, deposit(batch))
    readers[batch] = deposit
end
print(readers[2](5), readers[1](-2), readers[2](1), readers[3](0))
`;

// The remainder reads the final register values after the repeated region.
const arithmetic = `
local function score(enabled, x)
    if enabled then
        ${"x = (x + x + 7) % 1009\nx = (x * 3 + 2) % 257\n".repeat(240)}
        x += 17
    end
    return x
end
print(score(true, 4), score(false, 4), score(true, 91))
`;

// O2 can inline a prefix of each child while retaining its prototype at
// several sites. Different outer activations must still own distinct cells.
function nestedClosures(depth) {
  let body = "return value * 2";
  for (let i = 0; i < depth; i++) {
    body = `value += 1\nlocal function step${i}()\n${body}\nend\nreturn step${i}() + 2`;
  }
  return `local function make(value)
      return function()
          ${body}
      end
  end
  local first, second = make(1), make(20)
  print(first == second, first(), second(), first())`;
}

const repeatObservations = await readFile(new URL(
  "../tests/fixtures/conditional-repeat-restarts/observations.luau", import.meta.url,
), "utf8");
const nestedTableFieldOrder = await readFile(new URL(
  "../tests/fixtures/nested-table-field-order/source.luau", import.meta.url,
), "utf8");
const nestedTableFieldEffects = await readFile(new URL(
  "../tests/fixtures/nested-table-field-order/effects.luau", import.meta.url,
), "utf8");
const numericForOpenCapture = await readFile(new URL(
  "../tests/fixtures/numeric-for-open-capture/source.luau", import.meta.url,
), "utf8");
const numericForCaptureControls = await readFile(new URL(
  "../tests/fixtures/numeric-for-open-capture/controls.luau", import.meta.url,
), "utf8");
const pendingNumberedStore = await readFile(new URL(
  "../tests/fixtures/pending-numbered-store/source.luau", import.meta.url,
), "utf8");
const pendingCellEffects = await readFile(new URL(
  "../tests/fixtures/pending-cell-effects/source.luau", import.meta.url,
), "utf8");
const pendingNumberedStoreControl = await readFile(new URL(
  "../tests/fixtures/pending-numbered-store/control.luau", import.meta.url,
), "utf8");
const pendingCellEffectsControl = await readFile(new URL(
  "../tests/fixtures/pending-cell-effects/control.luau", import.meta.url,
), "utf8");
// Cross the settled list prefix into keyed and observable entries. The
// first callback changes the captured cell before the next field observes it;
// preserving the list tail also keeps the nil hole and final result.
const longConstructorMixed = `
local function build()
  local cell = 0
  local calls = ""
  local function read()
    return cell
  end
  local function bump(n)
    cell += n
    calls ..= tostring(n)
    return nil, read(), nil, 7
  end
  local t = { ${Array.from({length: 560}, (_, i) => i % 41).join(", ")},
    tag = (bump(2)),
    value = read(),
    bump(3),
  }
  return #calls, calls, read(), t[1], t[560], t.tag, t.value, t[561], t[562], t[563], t[564]
end
print(build())
`;
const programs = {
  longConstructorMixed,
  pendingCellEffectsControl,
  pendingNumberedStoreControl,
  pendingCellEffects,
  pendingNumberedStore,
  numericForOpenCapture, numericForCaptureControls,
  choices, captures, arithmetic, closures: nestedClosures(32), repeatObservations,
  nestedTableFieldOrder, nestedTableFieldEffects,
};
for (const [id, program] of Object.entries(programs)) {
  test(id, async t => {
    const tempDir = await mkdtemp(join(tmpdir(), "luau-boundaries-"));
    t.after(() => rm(tempDir, { recursive: true, force: true }));
    const originalPath = join(tempDir, id + ".luau");
    await writeFile(originalPath, program);
    for (const optimization of [0, 1, 2]) {
      await t.test(`O${optimization}`, async () => {
        const result = await runSemanticProfile({
          compiler: process.env.LUAU_COMPILE, bytecodeRunner: process.env.LUAU_BYTECODE_RUNNER,
          originalPath, optimization, tempDir, caseId: id + optimization,
        });
        assert.equal(result.comparison.status, "MATCH", JSON.stringify({
          comparison: result.comparison, original: result.originalExecution.stdout,
          recovered: result.reconstructedExecution?.stdout, error: result.reconstructedExecution?.stderr,
          compilerError: result.recoveredCompilation?.stderr,
        }));
      });
    }
  });
}
