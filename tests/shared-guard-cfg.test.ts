import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile} from "../src/decompile.js";
import {analyzePrototype} from "../src/reconstruct/Reconstructor.js";
import {sharedGuardRegion} from "../src/reconstruct/SharedGuards.js";

const fixture = new URL("./fixtures/shared-guard-cfg/", import.meta.url);
const profiles = ["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"];

function analyze(profile: string) {
  const bytes = readFileSync(new URL(profile + ".luauc", fixture));
  const d = decodeBytecode(bytes, {opcodeEncoding: "official"});
  if (!d.module) throw new Error("Fixture bytecode not decoded");
  const run = normalizeControlFlow(d.module).prototypes.find(proto => proto.debugName === "run");
  if (!run) throw new Error("Fixture run not found");
  return {bytes, ir: analyzePrototype(run)};
}

it.each(profiles)("keeps the guard order, nested work and open return at %s", profile => {
  const {bytes, ir} = analyze(profile);
  const root = ir.cfg.blocks[0]!;
  if (!profile.startsWith("O2")) {
    const follow = ir.postDominators.ipdom[root.id]!;
    const proof = sharedGuardRegion(ir, root, follow);
    expect(proof?.guards).toHaveLength(2);
    expect(proof?.region.size).toBeGreaterThan(2);
    const region = proof!.region;
    expect(ir.loops.filter(loop => loop.backEdges.some(
      edge => region.has(edge.from) && region.has(edge.to)))).toHaveLength(2);
  }
  const result = decompile(bytes, {opcodeEncoding: "official"});
  if (!result.ok) throw new Error(result.error);
  const run = result.source.split("local function drive")[0]!;
  const parameters = /local function run\(([^)]*)\)/.exec(run)![1]!.split(", ");
  const [a, b, c, needle, , packet] = parameters;
  expect(run).toContain(`if ${a} == ${needle} or ${b} == ${needle} or ${c} == ${needle} then`);
  expect(run).toContain(`return ${packet}()`);
});

it.each(["foreign-entry", "foreign-exit", "guard-prep", "capture", "open-call", "wrong-follow", "closed-cycle"])(
  "declines a region with %s", kind => {
    const {ir} = analyze("O0g2");
    const {blocks} = ir.cfg;
    const root = blocks[0]!;
    let follow = ir.postDominators.ipdom[root.id]!;
    const proof = sharedGuardRegion(ir, root, follow)!;
    const inner = blocks[[...proof.region].find(id => id !== proof.body.id)!]!;
    switch (kind) {
      case "foreign-entry":
        inner.predecessors.push(follow);
        break;
      case "foreign-exit":
        blocks.push({...blocks[follow]!, id: blocks.length, successors: []});
        inner.successors.push(blocks.length - 1);
        break;
      case "guard-prep": {
        const guard = proof.guards[0]!;
        guard.instructions.unshift({...guard.instructions[0]!, opcode: Opcode.MOVE});
        break;
      }
      case "capture":
      case "open-call":
        inner.instructions.push({...inner.instructions[0]!, opcode: kind === "capture" ? Opcode.CLOSEUPVALS : Opcode.CALL, b: 0});
        break;
      case "wrong-follow":
        follow = inner.id;
        break;
      case "closed-cycle": {
        for (const id of proof.region) {
          const b = blocks[id]!;
          b.successors = b.successors.map(succ => succ === follow ? proof.body.id : succ);
        }
        blocks[follow]!.predecessors = blocks[follow]!.predecessors.filter(id => !proof.region.has(id));
        break;
      }
    }
    expect(sharedGuardRegion(ir, root, follow)).toBeUndefined();
  },
);
