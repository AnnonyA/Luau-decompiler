import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decodeBytecode } from "../dist/decode/Decoder.js";
import { linkNumericStepEntries, normalizeControlFlow } from "../dist/decode/NormalizeControlFlow.js";
import { writeBytecode } from "../dist/decode/BytecodeWriter.js";
import { decompile } from "../dist/decompile.js";
import { compareTraces, runSemanticProfile } from "./bench-semantic.mjs";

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

const compoundBranchGuards = await readFile(new URL(
  "../tests/fixtures/compound-branch-guards/observations.luau", import.meta.url,
), "utf8");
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
const copiedLengthGuardEffects = await readFile(new URL(
  "../tests/fixtures/control-flow-normalization/length-guard-observations.luau", import.meta.url,
), "utf8");
const programs = {
  copiedLengthGuardEffects,
  longConstructorMixed,
  pendingCellEffectsControl,
  pendingNumberedStoreControl,
  pendingCellEffects,
  pendingNumberedStore,
  numericForOpenCapture, numericForCaptureControls,
  compoundBranchGuards, choices, captures, arithmetic, closures: nestedClosures(32), repeatObservations,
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

// These deliberately peeled CFGs are hand-assembled, so the original must
// execute from the fixture bytes, not from an approximation in Luau.
for (const id of ["same", "different", "monitor", "single", "fresh", "pack", "invariant", "parameter", "overwritten", "loop-tail", "terminal", "paired-fresh", "ref-step", "dup-step", "ref-guard", "open-fast-entry", "fast-ref", "ref-diamond", "fixed-iterator-join", "shared-fresh", "vararg-call", "peeled-fastcall", "peeled-namecall", "private-template-tail", "table-allocation-join", "close-only-prep", "fixed-call-frame", "template-scalar-preamble", "private-repeat-gate", "table-lookup-join", "peeled-guard", "step-less-body", "rotated-latch", "shared-fixed-return", "terminal-while-exit", "shared-prep-exit", "literal-step-less-prep", "captured-loop-scratch", "peeled-repeat-continue", "iterator-exhaustion-literal", "repeat-parity-entry", "nested-open-return", "open-tail-base", "terminal-open-call", "terminal-fixed-call-control", "ordinary-layout-bridge", "reused-terminal-prep", "reused-live-step-control", "shared-repeat-table-tail", "different-repeat-table-tail", "split-repeat-table-tail", "peeled-fast-vararg", "shared-open-continuation", "shared-fixed-continuation", "peeled-closure-store", "shared-repeat-prepared-store", "different-prepared-store", "iterator-exhaustion-phi", "iterator-exhaustion-overwrite", "iterator-exhaustion-closed", "repeat-known-first-guard", "repeat-first-guard-control", "shared-upvalue-header", "different-upvalue-header", "dual-entry", "private-open-list-diamond", "observed-fixed-list-diamond", "shared-parity-divisor", "ref-guard-reentry", "different-ref-guard", "immediate-parity-reentry", "fresh-vararg-template", "cached-vararg-template", "literal-first-while", "literal-while-must-bypass", "private-discard-name", "ordinary-discard-name", "shared-terminal-prep", "separate-terminal-prep", "literal-scratch-while", "literal-scratch-observed", "literal-scratch-open"]) {
  test(`sealed control flow: ${id}`, async t => {
    const tempDir = await mkdtemp(join(tmpdir(), "luau-shared-call-"));
    t.after(() => rm(tempDir, { recursive: true, force: true }));
    const family = id === "fresh" ? "iteration-val-closure" : id === "pack" ? "open-argument-entry" :
      id === "invariant" ? "invariant-for-entry" : id === "parameter" || id === "overwritten" ? "parameter-copy-branch" :
      id === "loop-tail" ? "loop-tail-scope" : id === "terminal" ? "numeric-terminal-branch" :
      id === "paired-fresh" ? "paired-fresh-entry" : id === "ref-step" ? "ref-capture-step-entry" :
      id === "dup-step" ? "dup-template-step" : id === "ref-guard" ? "ref-before-shared-guard" :
      id === "open-fast-entry" ? "open-fastcall1-entry" : id === "fast-ref" ? "fastcall-ref-initializer" :
      id === "ref-diamond" ? "ref-before-diamond-guard" :
      id === "fixed-iterator-join" ? "fixed-iterator-join" :
      id === "shared-fresh" ? "shared-fresh-entry" :
      id === "vararg-call" ? "shared-open-vararg-call" :
      id === "peeled-fastcall" ? "peeled-fastcall-packet" :
      id === "peeled-fast-vararg" ? "peeled-fast-vararg" :
      id === "peeled-closure-store" ? "peeled-closure-store" :
      (id === "shared-repeat-prepared-store" || id === "different-prepared-store") ? "shared-repeat-prepared-store" :
      (id === "shared-open-continuation" || id === "shared-fixed-continuation") ? "shared-open-continuation" :
      id === "peeled-namecall" ? "peeled-namecall" :
      id === "private-template-tail" ? "private-template-tail" :
      id === "table-allocation-join" ? "shared-table-allocation-join" :
      id === "close-only-prep" ? "close-only-numeric-prep" :
      id === "fixed-call-frame" ? "peeled-fixed-call-frame" :
      id === "template-scalar-preamble" ? "template-scalar-preamble" :
      id === "private-repeat-gate" ? "shared-private-repeat-gate" :
      id === "table-lookup-join" ? "table-allocation-and-lookup" :
      id === "step-less-body" ? "step-less-numeric-body" :
      id === "rotated-latch" ? "rotated-literal-latch" :
      id === "shared-fixed-return" ? "shared-fixed-return" :
      id === "terminal-while-exit" ? "terminal-while-exit" :
      id === "shared-prep-exit" ? "shared-prep-exit" :
      id === "literal-step-less-prep" ? "literal-step-less-prep" :
      id === "captured-loop-scratch" ? "captured-loop-scratch" :
      id === "peeled-repeat-continue" ? "peeled-repeat-continue" :
      id === "iterator-exhaustion-literal" ? "iterator-exhaustion-literal" :
      (id === "iterator-exhaustion-phi" || id === "iterator-exhaustion-overwrite" || id === "iterator-exhaustion-closed") ? "iterator-exhaustion-phi" :
      id === "dual-entry" ? "dual-entry-loop" :
      (id === "private-open-list-diamond" || id === "observed-fixed-list-diamond") ? "private-open-list-diamond" :
      (id === "shared-upvalue-header" || id === "different-upvalue-header") ? "shared-upvalue-header" :
      (id === "ref-guard-reentry" || id === "different-ref-guard") ? "ref-guard-reentry" :
      (id === "fresh-vararg-template" || id === "cached-vararg-template") ? "peeled-vararg-template" :
      (id === "shared-terminal-prep" || id === "separate-terminal-prep") ? "shared-terminal-prep" :
      (id === "private-discard-name" || id === "ordinary-discard-name") ? "private-discard-name" :
      id.startsWith("literal-scratch-") ? "literal-first-while" :
      (id === "literal-first-while" || id === "literal-while-must-bypass") ? "literal-first-while" :
      id === "immediate-parity-reentry" ? "immediate-parity-reentry" :
      id === "shared-parity-divisor" ? "shared-parity-divisor" :
      id === "repeat-parity-entry" ? "repeat-parity-entry" :
      (id === "repeat-known-first-guard" || id === "repeat-first-guard-control") ? "repeat-known-first-guard" :
      id === "nested-open-return" ? "nested-open-return" :
      id === "open-tail-base" ? "open-tail-base" :
      (id === "terminal-open-call" || id === "terminal-fixed-call-control") ? "terminal-open-call" :
      id === "ordinary-layout-bridge" ? "ordinary-layout-bridge" :
      (id === "reused-terminal-prep" || id === "reused-live-step-control") ? "reused-terminal-prep" :
      (id === "shared-repeat-table-tail" || id === "different-repeat-table-tail" || id === "split-repeat-table-tail") ? "shared-repeat-table-tail" :
      id === "peeled-guard" ? "peeled-guard" : "shared-fixed-call";
    const fixture = fileURLToPath(new URL(`../tests/fixtures/${family}/${id}.luauc`, import.meta.url));
    const bytes = await readFile(fixture);
    const run = (program, args) => {
      const result = spawnSync(program, args, {cwd: tempDir, timeout: 15000});
      assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString("utf8"));
      return result.stdout;
    };
    const original = run(process.env.LUAU_BYTECODE_RUNNER, [fixture]);
    if (id !== "terminal-fixed-call-control" && id !== "shared-fixed-continuation") assert.match(original.toString("utf8"), /\tnil/);
    if (id === "fresh" || id === "peeled-closure-store") assert.equal(original.toString("utf8").trimEnd(), "false\tfalse\t42\t21\tnil");
    if (id === "pack") assert.equal(original.toString("utf8").trimEnd(),
      "producer\nconsumer\t10\tnil\tvalue\tnil\nproducer\nconsumer\t20\tnil\tvalue\tnil");
    if (id === "invariant") assert.equal(original.toString("utf8").trimEnd(), "6\tnil");
    if (id === "parameter") assert.equal(original.toString("utf8").trimEnd(), "1\t2\tnil\n2\t3\tnil\n1\t3\tnil");
    if (id === "overwritten") assert.equal(original.toString("utf8").trimEnd(), "1\t2\tnil\n1\t3\tnil\n1\t3\tnil");
    if (id === "loop-tail") assert.equal(original.toString("utf8").trimEnd(), "100\t0\tnil\n0\t0\tnil\n1\t0\tnil");
    if (id === "terminal") assert.equal(original.toString("utf8").trimEnd(), "2\tnil\n3\tnil\n99\tnil");
    if (id === "paired-fresh") assert.equal(original.toString("utf8").trimEnd(), "true\tfalse\t42\t7\tnil");
    if (id === "ref-step") assert.equal(original.toString("utf8").trimEnd(), "false\n97\t10\tnil\n97\t20\tnil\n97\t30\tnil");
    if (id === "dup-step") assert.equal(original.toString("utf8").trimEnd(), "17\tnil\n17\tnil\n17\tnil");
    if (id === "ref-guard") assert.equal(original.toString("utf8").trimEnd(), "false\n3\tnil\n3\tnil\nnil");
    if (id === "open-fast-entry" || id === "peeled-fast-vararg") assert.equal(original.toString("utf8").trimEnd(),
      ["12\tnil", ...Array(3).fill("fallback\t#\t10\tnil\ttail\tnil"), "21\tnil"].join("\n"));
    if (id === "fast-ref") assert.equal(original.toString("utf8").trimEnd(), "push\t11\tnil\npush\t12\tnil\npush\t13\tnil");
    if (id === "ref-diamond") assert.equal(original.toString("utf8").trimEnd(), "only-first\n8\t8\tnil\n8\t8\tnil");
    if (id === "fixed-iterator-join") assert.equal(original.toString("utf8").trimEnd(),
      "left factory\n17\tnil\nright factory\n23\tnil");
    if (id === "shared-fresh") assert.equal(original.toString("utf8").trimEnd(), "false\n102\t1\tnil\n102\t2\tnil");
    if (id === "vararg-call") assert.equal(original.toString("utf8").trimEnd(),
      "args\t10\tnil\thole\tnil\n17\tnil\nargs\t10\tnil\thole\tnil\n23\tnil");
    if (id === "peeled-fastcall") assert.equal(original.toString("utf8").trimEnd(),
      "5\tnil\nfallback\t1\t2\nfallback\t2\t2\nfallback\t3\t2\n66\tnil");
    if (id === "peeled-namecall") assert.equal(original.toString("utf8").trimEnd(), "6\tnil");
    if (id === "private-template-tail") assert.equal(original.toString("utf8").trimEnd(), "10\t99\tnil");
    if (id === "table-allocation-join") assert.equal(original.toString("utf8").trimEnd(),
      "only-first\nkeyed\t100\t200\tnil\t17\tnil\nkeyed\t100\t200\tnil\t17\tnil");
    if (id === "close-only-prep") assert.equal(original.toString("utf8").trimEnd(), "42\tnil\t0\n42\tnil\t0\nfalse");
    if (id === "fixed-call-frame") assert.equal(original.toString("utf8").trimEnd(), "item\tab\t1\nitem\tab\t2\n99\tnil");
    if (id === "template-scalar-preamble") assert.equal(original.toString("utf8").trimEnd(), "10\t99\tnil");
    if (id === "private-repeat-gate") assert.equal(original.toString("utf8").trimEnd(), "3\t0\tnil\n3\t0\tnil");
    if (id === "table-lookup-join") assert.equal(original.toString("utf8").trimEnd(),
      "only-first\n97\t98\t99\tnil\n97\t98\t99\tnil");
    if (id === "shared-prep-exit") assert.equal(original.toString("utf8").trimEnd(), "body\ntail\nafter\n43\tnil\ntail\nafter\n43\tnil\ntail\nafter\n43\tnil");
    if (id === "terminal-fixed-call-control") assert.equal(original.toString("utf8").trimEnd(), "1\n2\nleft\n1\n2\nright");
    if (id === "peeled-guard") assert.equal(original.toString("utf8").trimEnd(), "2\tnil");
    if (id === "reused-terminal-prep") assert.equal(original.toString("utf8").trimEnd(), "2\tnil");
    if (id === "reused-live-step-control") assert.equal(original.toString("utf8").trimEnd(), "4\tnil");
    if (id === "shared-repeat-prepared-store" || id === "shared-repeat-table-tail" || id === "split-repeat-table-tail") assert.equal(original.toString("utf8").trimEnd(), "r\tr\tnil\nr\tr\tnil");
    if (id === "different-prepared-store") assert.equal(original.toString("utf8").trimEnd(), "r\tr\tnil\nother\tnil\tnil");
    if (id === "different-repeat-table-tail") assert.equal(original.toString("utf8").trimEnd(), "left\tnil\tnil\nr\tr\tnil");
    if (id === "shared-open-continuation") assert.equal(original.toString("utf8").trimEnd(), "1\n2\nleft\tnil\ttail\tnil\nafter\n1\n2\nright\tnil\ttail\tnil\nafter");
    if (id === "shared-fixed-continuation") assert.equal(original.toString("utf8").trimEnd(), "1\n2\nleft\nafter\n1\n2\nright\nafter");
    if (id === "ordinary-layout-bridge") assert.equal(original.toString("utf8").trimEnd(), "i\t1\ni\t2\ni\t3\ndone\tnil");
    if (id === "open-tail-base" || id === "terminal-open-call") assert.equal(original.toString("utf8").trimEnd(), "1\n2\nleft\tnil\ttail\tnil\n1\n2\nright\tnil\ttail\tnil");
    if (id === "nested-open-return") assert.equal(original.toString("utf8").trimEnd(), "first\nfalse\tfirst\tnil\tmiddle\tnil\nsecond\nfalse\tsecond\tnil\tmiddle\tnil\ntrue\tok\nfalse\tmissing\nfalse\tmissing");
    if (id === "repeat-known-first-guard") assert.equal(original.toString("utf8").trimEnd(), "1\n3\n4\n5\n99\tnil");
    if (id === "repeat-first-guard-control") assert.equal(original.toString("utf8").trimEnd(), "2\n99\tnil");
    if (id === "private-open-list-diamond") assert.equal(original.toString("utf8").trimEnd(), "44\t2\tleft\tnil\ttail\tnil\n44\t2\tright\tnil\ttail\tnil");
    if (id === "observed-fixed-list-diamond") assert.equal(original.toString("utf8").trimEnd(), "44\t2\tleft\tnil\ttail\tnil\ntrue\n44\t2\tright\tnil\ttail\tnil\ntrue");
    if (id === "dual-entry") assert.equal(original.toString("utf8").trimEnd(), "2\tnil\n2\tnil\n3\tnil\n2\tnil");
    if (id === "shared-upvalue-header") assert.equal(original.toString("utf8").trimEnd(), "1\n2\n3\n99\tnil");
    if (id === "different-upvalue-header") assert.equal(original.toString("utf8").trimEnd(), "2\n99\tnil");
    if (id === "fresh-vararg-template" || id === "cached-vararg-template") assert.equal(original.toString("utf8").trimEnd(),
      [1,2,3].map(i=>`${i}\t7\tnil\t12\tfalse\t0`).join("\n"));
    if (id === "literal-first-while" || id === "literal-while-must-bypass")
      assert.equal(original.toString("utf8").trimEnd(), id === "literal-first-while" ? "3\tnil" : "1\tnil");
    if (id === "private-discard-name" || id === "ordinary-discard-name")
      assert.equal(original.toString("utf8").trimEnd(), "effect\n3\tnil");
    if (id === "ref-guard-reentry") assert.equal(original.toString("utf8").trimEnd(), "2\tnil\n11\tnil");
    if (id === "different-ref-guard") assert.equal(original.toString("utf8").trimEnd(), "11\tnil\n11\tnil");
    if (id === "repeat-parity-entry" || id === "shared-parity-divisor" || id === "immediate-parity-reentry") assert.equal(original.toString("utf8").trimEnd(), "1\n3\n5\n7\n8\tnil");
    if (id === "iterator-exhaustion-phi") assert.equal(original.toString("utf8").trimEnd(), "4\t0\tnil\n17\t9\n3\t5\tnil\n17\t9\n-1\t0\tnil\n17\t9");
    if (id === "iterator-exhaustion-closed") assert.equal(original.toString("utf8").trimEnd(), "4\t0\tnil\n17\t9\n123\n3\t5\tnil\n17\t9\n123\n-1\t0\tnil\n17\t9\n123");
    if (id === "iterator-exhaustion-overwrite") assert.equal(original.toString("utf8").trimEnd(), "77\t0\tnil\n17\t9\n3\t5\tnil\n17\t9\n77\t0\tnil\n17\t9");
    if (id === "iterator-exhaustion-literal") assert.equal(original.toString("utf8").trimEnd(), "-7\t-10\t-11\tnil\n-7\t-7\t-11\tnil");
    if (id === "peeled-repeat-continue") assert.equal(original.toString("utf8").trimEnd(), "1\n3\n4\n5\n5\tnil\n1\n1\tnil\n1\n2\tnil");
    if (id === "captured-loop-scratch") assert.equal(original.toString("utf8").trimEnd(), "3\t3\t4\t5\t7\tnil\n3\t3\t4\t5\t7\tnil\n3\t7\t8\t9\t10\tnil");
    if (id === "literal-step-less-prep") assert.equal(original.toString("utf8").trimEnd(), "body\n43\tnil\n43\tnil\nbody\n43\tnil\n43\tnil\nbody\n43\tnil\n43\tnil\n43\tnil\nbody\n43\tnil");
    if (id === "terminal-while-exit") assert.equal(original.toString("utf8").trimEnd(), "1\ntrue\tnil\n1\n2\n3\ntail\n1\n2\n3\ntail\nfalse\tnil");
    if (id === "shared-fixed-return") assert.equal(original.toString("utf8").trimEnd(), "false\tnil\nIsA\nGetKeys\ntrue\tnil\nIsA\nfalse\tnil\nIsA\nnil\tnil\nIsA\nGetKeys\ntrue\tnil");
    if (id === "step-less-body") assert.equal(original.toString("utf8").trimEnd(), "left\n43\tnil\nright\n43\tnil\n43\tnil\nfalse");
    if (id === "rotated-latch") assert.equal(original.toString("utf8").trimEnd(), "1\n2\n3\n3\tnil\n1\n2\n3\n3\tnil");
    if (id.startsWith("literal-scratch-")) assert.equal(original.toString("utf8").trimEnd(),
      id === "literal-scratch-observed" ? "77\n4\n4\n3\tnil" :
        id === "literal-scratch-open" ? "3\tnil\n7\tnil\t9\tnil" : "3\tnil");
    if (id === "shared-terminal-prep" || id === "separate-terminal-prep")
      assert.equal(original.toString("utf8").trimEnd(),
        `bypass\n${id === "shared-terminal-prep" ? 42 : 99}\tnil\n42\tnil\n71\tnil`);
    const output = decompile(bytes, {opcodeEncoding: "official"});
    assert.equal(output.ok, true, output.error);
    const sourcePath = join(tempDir, "recovered.luau"), binaryPath = join(tempDir, "recovered.luauc");
    await writeFile(sourcePath, output.source);
    for (const opt of [0, 1, 2]) {
      await writeFile(binaryPath, run(process.env.LUAU_COMPILE, ["--binary", `-O${opt}`, "-g1", sourcePath]));
      assert.deepEqual(run(process.env.LUAU_BYTECODE_RUNNER, [binaryPath]), original, `O${opt}`);
    }
  });
}

// The Rosetta transform can emit different byte layouts for the same source.
// Seal one authored O1g1+x5 input; compile only the reconstructed source.
test("copied length guard with a shared comparison on sealed x5 bytecode", async t => {
  const original = await readFile(new URL(
    "../tests/fixtures/control-flow-normalization/length-guard-observations-O1g1-x5.luauc", import.meta.url,
  ));
  const temp = await mkdtemp(join(tmpdir(), "luau-length-guard-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  assert.equal(createHash("sha256").update(original).digest("hex"),
    "df0ecb5994a187753470d8a0bafc7691b55ab2743c9bffe6b37e1839124f8bd8");
  const result = decompile(original, { opcodeEncoding: "official" });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const source = join(temp, "recovered.luau");
  await writeFile(source, result.source);
  const compiled = spawnSync(process.env.LUAU_COMPILE, ["--binary", "-O1", "-g1", source],
    { timeout: 15000, maxBuffer: 1024 * 1024 });
  assert.equal(compiled.status, 0, compiled.stderr?.toString());
  assert.equal(compiled.stdout[0], original[0]);
  const run = async (name, bytes) => {
    const path = join(temp, name + ".luauc");
    await writeFile(path, bytes);
    const trace = spawnSync(process.env.LUAU_BYTECODE_RUNNER, [path],
      { timeout: 3000, encoding: "utf8", maxBuffer: 1024 * 1024 });
    return { ok: trace.status === 0 && !trace.signal && !trace.error, stdout: trace.stdout, stderr: trace.stderr };
  };
  const expected = await run("original", original);
  const actual = await run("recovered", compiled.stdout);
  assert.equal(compareTraces(expected, actual).status, "MATCH", JSON.stringify({ expected, actual }));
});


// Verify the isolated bytecode rewrite on the real VM. Its entry is
// already in the layout the matcher accepts.
test("sealed numeric step entry retains VM results and poll", async t => {
  const temp = await mkdtemp(join(tmpdir(), "luau-first-literal-guard-"));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const original = await readFile(new URL("../tests/fixtures/initial-literal-guard/initial-literal-guard.luauc", import.meta.url));
  assert.equal(createHash("sha256").update(original).digest("hex"), "a94b4be7c46083e980979035dea0f2dc54c2a3cac9c2db8e05c3b5738247f49b");
  const {module} = decodeBytecode(original, {opcodeEncoding: "official"});
  const raw = module.prototypes[module.mainProtoId];
  const rewritten = linkNumericStepEntries(raw, module.prototypes);
  assert.notEqual(rewritten, raw);
  const repacked = writeBytecode({
    numParams: raw.numParams, numUpvalues: raw.numUpvalues, maxStackSize: raw.maxStackSize,
    constants: raw.constants,
    instructions: Array.from(rewritten.code),
  }, {version: 6, typesVersion: 1});
  const run = async (name, bytes) => {
    const p = join(temp, name + ".luauc");
    await writeFile(p, bytes);
    const result = spawnSync(process.env.LUAU_BYTECODE_RUNNER, [p], {timeout: 15000});
    assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString("utf8"));
    return result.stdout;
  };
  const before = await run("before", original);
  assert.equal(before.toString("utf8").trimEnd(), "3\tnil");
  assert.deepEqual(await run("after", repacked), before);
});

// The repeated entry either recreates the same table packet or supplies a
// different element. Always run the exact original and normalized bytes.
test("peeled loop packets preserve values, ordered exits, and object identity", async t => {
  const temp = await mkdtemp(join(tmpdir(), "luau-peeled-newtable-"));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const run = (file, args) => {
    const result = spawnSync(file, args, {timeout: 15000});
    assert.equal(result.status, 0, result.error?.message ?? result.stderr?.toString());
    return result.stdout;
  };
  const bytecodeRunner = process.env.LUAU_BYTECODE_RUNNER;
  for (const [family, id, trace, recoverSource] of [
    ["peeled-newtable", "peeled-newtable", "1\t2\tfalse\tnil\n", true],
    ["peeled-newtable", "different-newtable-input", "1\t99\tfalse\tnil\n", false],
    ["peeled-newtable", "peeled-newtable-negation", "-1\t-2\tfalse\tnil\n", true],
    ["peeled-newtable", "peeled-newtable-multiply", "1\t4\tfalse\tnil\n", true],
    ["peeled-newtable", "different-newtable-negation", "-1\t-1\tfalse\tnil\n", false],
    ["peeled-move-guard", "peeled-move-guard", "6\tnil\n", true],
    ["peeled-move-guard", "peeled-move-guard-reversed", "26\tnil\n", false],
    ["peeled-close-packet", "peeled-close-packet", "11\t21\t31\tnil\n", true],
    ["peeled-close-packet", "different-close-threshold", "11\t31\t32\tnil\n", false],
    ["peeled-inner-test", "peeled-inner-test", "315\tnil\n", true],
    ["peeled-inner-test", "observed-inner-test-bound", "477\tnil\n", false],
    ["peeled-upvalue-prelude", "peeled-upvalue-prelude", "tick\t1\tnil\ntick\t2\tnil\ntick\t3\tnil\n13\tnil\n", true],
    ["peeled-upvalue-prelude", "different-upvalue-store-key", "tick\t1\tnil\ntick\t2\tnil\ntick\t3\tnil\n11\t13\n", false],
    ["peeled-fixed-fastcall", "peeled-fixed-fastcall", "33\tnil\n", true],
    ["peeled-fixed-fastcall", "different-fastcall-guard-operand", "13\tnil\n", false],
    ["peeled-subtraction", "peeled-subtraction", "10\t19\t28\tnil\n", true],
    ["peeled-subtraction", "peeled-subtraction-immediate", "9\t19\t29\tnil\n", true],
    ["peeled-subtraction", "different-subtraction-operand", "10\t20\t30\tnil\n", false],
    ["peeled-table-prefix", "peeled-table-prefix", "12\tnil\n" + "fallback\t#\t10\tnil\ttail\tnil\n".repeat(3) + "0\tnil\n", true],
    ["peeled-table-prefix", "different-table-prefix-test", "4\tnil\n" + "fallback\t#\t10\tnil\ttail\tnil\n".repeat(3) + "0\tnil\n", false],
    ["peeled-inner-reset", "peeled-inner-reset", "315\tnil\n", true],
    ["peeled-inner-reset", "different-inner-reset", "211\tnil\n", false],
    ["peeled-concat", "peeled-concat", "x1\tnil\nx2\tnil\nx3\tnil\n", true],
    ["peeled-concat", "different-concat-prefix", "x1\tnil\ny2\tnil\ny3\tnil\n", false],
  ]) {
    const originalPath = fileURLToPath(new URL(`../tests/fixtures/${family}/${id}.luauc`, import.meta.url));
    const original = run(bytecodeRunner, [originalPath]);
    assert.equal(original.toString(), trace);
    const bytes = await readFile(originalPath);
    const {module} = decodeBytecode(bytes, {opcodeEncoding: "official"});
    const normalized = normalizeControlFlow(module);
    const pack = index => {
      const p = normalized.prototypes[index];
      return {numParams: p.numParams, numUpvalues: p.numUpvalues, maxStackSize: p.maxStackSize, isVararg: p.isVararg,
        constants: p.constants, instructions: Array.from(p.code), children: p.childProtoIds.map(pack)};
    };
    const vm = join(temp, id + "-normalized.luauc");
    await writeFile(vm, writeBytecode(pack(normalized.mainProtoId), {version: 6, typesVersion: 1}));
    assert.deepEqual(run(bytecodeRunner, [vm]), original);
    // The intentionally non-equivalent prefix still has two genuine entry
    // lanes. It is not eligible for this source reconstruction.
    if (!recoverSource) continue;
    const output = decompile(bytes, {opcodeEncoding: "official"});
    assert.equal(output.ok, true, JSON.stringify(output.error));
    const source = join(temp, id + ".luau"), recompiled = join(temp, id + ".luauc");
    await writeFile(source, output.source);
    for (const opt of [0, 1, 2]) {
      await writeFile(recompiled, run(process.env.LUAU_COMPILE, ["--binary", `-O${opt}`, "-g1", source]));
      assert.deepEqual(run(bytecodeRunner, [recompiled]), original, `O${opt}`);
    }
  }
});
