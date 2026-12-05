import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {computeLiveness} from "../src/dataflow/Liveness.js";
import {decodeBytecode} from "../src/decode/Decoder.js";
import {normalizeControlFlow} from "../src/decode/NormalizeControlFlow.js";
import {Opcode} from "../src/decode/Opcode.js";
import {decompile} from "../src/decompile.js";
import {analyzePrototype} from "../src/reconstruct/Reconstructor.js";
import {twoSidedGuardRegion} from "../src/reconstruct/SharedGuards.js";

const dir = new URL("./fixtures/latch-guards/", import.meta.url);
function fixture(profile: string) {
  const bytes = readFileSync(new URL(profile + ".luauc", dir));
  const d = decodeBytecode(bytes, {opcodeEncoding:"official"});
  const p = normalizeControlFlow(d.module!).prototypes.find(p=>p.debugName==="choose")!;
  const ir = analyzePrototype(p);
  const liveness = computeLiveness(ir.cfg);
  const loop = ir.loops.find(x=>x.kind==="generic-for")!;
  const edge = ir.cfg.blocks[loop.latch]!.instructions.at(-1)!;
  const roots = ir.cfg.blocks.filter(b=>twoSidedGuardRegion(ir,b,loop.latch,liveness));
  return {bytes, ir, loop, edge, roots, prove:(id:number)=>twoSidedGuardRegion(ir,ir.cfg.blocks[id]!,loop.latch,liveness)};
}

it.each(["O0g1","O0g2","O1g1","O1g2","O2g1","O2g2"])(
  "reuses the generic iterator state without suppressing the lookup effects at %s", profile=>{
    const r = fixture(profile);
    expect(r.roots.length).toBeGreaterThan(0);
    for (const root of r.roots)
      expect([...r.prove(root.id)!.carriedIteratorRegisters]).toEqual([r.edge.a+2]);
    const result = decompile(r.bytes,{opcodeEncoding:"official"});
    if(!result.ok)throw new Error(result.error);
    expect(result.validation).toEqual([]);
    const choose = result.source.split("local function run")[0]!;
    expect(choose).toMatch(/not (\w+) or not \1\.skip or not \1\.skip\[/);
    expect(choose).toMatch(/return "done", nil, #\w+/);
  },
);

it.each(["other-value","other-register","explicit-write","not-generic"])(
  "rejects an apparent continuation with %s", bad=>{
    const r = fixture("O0g2"), root = r.roots[0]!;
    const proof=r.prove(root.id)!;
    const phis=r.ir.ssa.phis.get(r.loop.latch)!;
    const phi=phis[0]!;
    const fromWork=phi.operands.find(op=>proof.region.has(op.pred))!;
    const external=phi.operands.find(op=>!r.loop.blocks.includes(op.pred))!;
    if(bad==="other-value")fromWork.value=external.value;
    if(bad==="other-register")phi.register++;
    if(bad==="explicit-write") {
      const body=proof.body;
      body.instructions.unshift({...body.instructions[0]!,defs:[phi.register]});
    }
    if(bad==="not-generic") r.edge.opcode=Opcode.FORNLOOP;
    expect(r.prove(root.id)).toBeUndefined();
  }
);
