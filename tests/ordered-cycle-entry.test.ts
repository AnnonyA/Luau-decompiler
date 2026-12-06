import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {shareOrderedCycleEntry} from "../src/decode/ShareOrderedCycleEntry.js";
import {abc,ad,decode,Opcode,proto,sourceOf} from "./helpers.ts";

it.each(["same entry", "different threshold", "outside scratch read", "live-in scratch"] as const)(
  "shares a copied ordered pretest without changing real loop operands (%s)", variant => {
    const words: number[] = [], labels = new Map<string, number>();
    const patches: Array<[number, Opcode, number, string]> = [];
    const label = (name: string) => labels.set(name, words.length);
    const jump = (o: Opcode, a: number, to: string, aux?: number) => {
      patches.push([words.length, o, a, to]); words.push(0);
      if (aux !== undefined) words.push(aux);
    };
    jump(Opcode.JUMPIFNOT, 1, "hot");
    label("cold");
    words.push(ad(Opcode.LOADN, 3, 0));
    jump(Opcode.JUMPIFNOTLT, 3, "exit", 0);
    label("body");
    words.push(abc(Opcode.MOVE, 6, 2), abc(Opcode.MOVE, 7, 0), abc(Opcode.CALL, 6, 2, 1),
      abc(Opcode.SUBK, 0, 0, 0));
    jump(Opcode.JUMPBACK, 0, "hot");
    label("hot");
    words.push(abc(Opcode.MOVE, 4, variant === "live-in scratch" ? 5 : 2));
    jump(Opcode.JUMPIFNOT, 4, "choose");
    words.push(ad(Opcode.LOADN, 5, 0));
    label("choose");
    jump(Opcode.JUMPIFNOT, 4, "fallback");
    words.push(abc(Opcode.MOVE, 3, 5));
    jump(Opcode.JUMPIFNOTLT, 3, "exit", 0);
    jump(Opcode.JUMP, 0, "body");
    label("fallback");
    words.push(ad(Opcode.LOADN, 3, variant === "different threshold" ? 1 : 0));
    jump(Opcode.JUMPIFNOTLT, 3, "exit", 0);
    jump(Opcode.JUMP, 0, "body");
    label("exit");
    words.push(abc(Opcode.RETURN, variant === "outside scratch read" ? 5 : 0, 2));
    for (const [pc, o, a, to] of patches) words[pc] = ad(o, a, labels.get(to)! - pc - 1);
    const fixture = proto({
      numParams: 3, maxStackSize: 8, constants: [{kind: "number", value: 1}],
      instructions: words,
    });
    const before = decode(fixture).module.prototypes[0]!;
    const after = shareOrderedCycleEntry(before);
    if (variant !== "same entry") { expect(after).toBe(before); return; }
    expect(after.instructions.find(i => i.pc === labels.get("cold")))
      .toMatchObject({opcode: Opcode.JUMP, jumpTarget: labels.get("hot")});
    expect([...before.code].flatMap((word, pc) => word === after.code[pc] ? [] : [pc]))
      .toEqual([labels.get("cold")]);
    expect(after.instructions.find(i => i.opcode === Opcode.JUMPBACK)?.jumpTarget).toBe(labels.get("hot"));
    const vm = process.env.LUVEX_NATIVE_LUAU;
    if (!vm) return;
    const src = sourceOf(proto({children: [fixture], instructions: [
      ad(Opcode.NEWCLOSURE, 0, 0), abc(Opcode.RETURN, 0, 2),
    ]}));
    const dir = mkdtempSync(join(tmpdir(), "luvex-order-pretest-"));
    try {
      const file = join(dir, "loop.luau");
      writeFileSync(file, `local run=assert(loadstring(${JSON.stringify(src)}))()
for _, cold in ipairs({true, false}) do
  print("done", run(3, cold, function(n) print("step", n) end))
  print("zero", run(0, cold, function() error("entered empty loop") end))
end
`);
      expect(execFileSync(vm, [file], {encoding: "utf8", timeout: 5000})).toBe(
        "step\t3\nstep\t2\nstep\t1\ndone\t0\nzero\t0\n".repeat(2),
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);
