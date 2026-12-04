import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {computeLiveness} from "../src/dataflow/Liveness.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile} from "../src/decompile.js";
import {analyzePrototype} from "../src/reconstruct/Reconstructor.js";
import {twoSidedGuardRegion} from "../src/reconstruct/SharedGuards.js";

const dir = new URL("./fixtures/two-sided-guards/", import.meta.url);
function fixture(profile: string) {
  const bytes = readFileSync(new URL(profile + ".luauc", dir));
  const decoded = decodeBytecode(bytes, {opcodeEncoding: "official"});
  if (!decoded.module) throw new Error("No decoded fixture");
  const proto = normalizeControlFlow(decoded.module).prototypes.find(p => p.debugName === "exercise")!;
  const ir = analyzePrototype(proto);
  const root = ir.cfg.blocks[0]!;
  const follow = ir.postDominators.ipdom[root.id]!;
  const liveness = computeLiveness(ir.cfg);
  return {bytes, ir, root, follow, liveness, shape: () => twoSidedGuardRegion(ir, root, follow, liveness)};
}

it.each(["O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"])(
  "keeps one copy per arm with both merged scalars and a nil hole at %s", profile => {
    const r = fixture(profile);
    const proof = r.shape();
    expect(proof).toBeDefined();
    expect(proof!.guards).toHaveLength(4);
    expect(r.ir.ssa.phis.get(r.follow)).toHaveLength(2);
    const result = decompile(r.bytes, {opcodeEncoding: "official"});
    if (!result.ok) throw new Error(result.error);
    expect(result.validation).toEqual([]);
    const body = result.source.split("local function run")[0]!;
    const [, parameters] = /local function exercise\(([^)]+)\)/.exec(body)!;
    const [a,b,c,d,marker] = parameters!.split(", ");
    expect(body).toContain(`if (${a} == ${marker} or ${b} == ${marker}) and (${c} == ${marker} or ${d} == ${marker}) then`);
    expect(body.match(/\bfor\s+\w+\s*=/g)).toHaveLength(2);
    expect(body).toMatch(/return \w+, nil, \w+/);
  },
);

it.each(["other-entry", "other-exit", "guard-cycle", "guard-store", "capture-lifetime", "open-result"])(
  "declines a decision with %s", bad => {
    const r = fixture("O0g2");
    const proof = r.shape()!;
    const body = proof.body, middle = proof.guards[1]!;
    const first = middle.instructions[0]!;
    if (bad === "other-entry") body.predecessors.push(r.follow);
    if (bad === "other-exit") {
      body.successors.push(r.ir.cfg.blocks.length);
      r.ir.cfg.blocks.push({...body, id: r.ir.cfg.blocks.length, successors: []});
    }
    if (bad === "guard-cycle") middle.successors[0] = r.root.id;
    if (bad === "guard-store") middle.instructions.unshift({...first, opcode: Opcode.SETGLOBAL});
    if (bad === "capture-lifetime") body.instructions.unshift({...first, opcode: Opcode.CLOSEUPVALS});
    if (bad === "open-result") {
      const call = [...proof.region].flatMap(id => r.ir.cfg.blocks[id]!.instructions).find(i => i.call)!;
      body.instructions.unshift({...call, c:0});
    }
    expect(r.shape()).toBeUndefined();
  },
);
