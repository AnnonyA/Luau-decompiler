import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shareOpenListLanes } from "../src/decode/NormalizeControlFlow.ts";
import { abc, ad, decode, Opcode, proto, sourceOf } from "./helpers.ts";

it.each(["same suffix", "different string argument", "different subscript", "poll"] as const)(
  "keeps the preceding table field on its original branch before a common open append (%s)", variant => {
    const constants = [
      {kind: "string" as const, value: "select"}, {kind: "string" as const, value: "#"},
      {kind: "number" as const, value: 1}, {kind: "number" as const, value: 2},
    ];
    const packet = (right: boolean) => [
      abc(Opcode.GETGLOBAL, 4), 0,
      ad(Opcode.LOADK, 5, right && variant === "different string argument" ? 2 : 1),
      abc(Opcode.GETVARARGS, 6), abc(Opcode.CALL, 4),
      abc(Opcode.SETLIST, 1, 2), 1,
      ad(Opcode.LOADK, 2, right && variant === "different subscript" ? 3 : 2), abc(Opcode.GETTABLE, 3, 1, 2),
    ];
    const { module } = decode(proto({
      numParams: 1, isVararg: true, constants,
      instructions: [
        abc(Opcode.PREPVARARGS, 1), abc(Opcode.NEWTABLE, 1), 3,
        ad(Opcode.JUMPIF, 0, 11), ad(Opcode.LOADN, 3, 7), ...packet(false),
        ad(variant === "poll" ? Opcode.JUMPBACK : Opcode.JUMP, 0, 10),
        ad(Opcode.LOADN, 3, 9), ...packet(true), abc(Opcode.RETURN, 1, 2),
      ],
    }));
    const p = module.prototypes[module.mainProtoId]!, output = shareOpenListLanes(p);
    expect(output.instructions.find(i => i.pc === 4)?.d).toBe(7);
    expect(output.instructions.find(i => i.pc === 15)?.d).toBe(9);
    expect(output.instructions.find(i => i.pc === 5)?.jumpTarget).toBe(variant === "same suffix" ? 16 : undefined);
    expect(output === p).toBe(variant !== "same suffix");
  },
);

it.each(["same suffix", "different list index", "different result base", "open inputs", "poll"] as const)(
  "keeps both argument setups and shares exactly one fixed-input open table append (%s)", variant => {
    const n = Opcode;
    const { module } = decode(proto({
      numParams: 1, isVararg: true, constants: [{kind: "string", value: "produce"}],
      instructions: [
        abc(n.PREPVARARGS, 1), abc(n.NEWTABLE, 1), 4,
        ad(n.JUMPIF, 0, 7),        // 3 -> 11, the second argument setup.
        abc(n.GETGLOBAL, 2), 0,
        ad(n.LOADN, 3, 7),
        abc(n.CALL, 2, variant === "open inputs" ? 0 : 2, 0),
        abc(n.SETLIST, 1, 2), 1,
        ad(variant === "poll" ? n.JUMPBACK : n.JUMP, 0, 6), // 10 -> 17
        abc(n.GETGLOBAL, 2), 0,
        ad(n.LOADN, 3, 9),
        abc(n.CALL, 2, variant === "open inputs" ? 0 : 2, 0),
        abc(n.SETLIST, 1, variant === "different result base" ? 3 : 2), variant === "different list index" ? 2 : 1,
        abc(n.RETURN, 1, 2),
      ],
    }));
    const input = module.prototypes[module.mainProtoId]!, result = shareOpenListLanes(input);
    expect(result.instructions.find(i => i.pc === 6)?.d).toBe(7);
    expect(result.instructions.find(i => i.pc === 13)?.d).toBe(9);
    expect(result.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(variant === "same suffix" ? 14 : undefined);
    expect(result.instructions.find(i => i.pc === 8)?.opcode).toBe(n.SETLIST);
    expect(result.instructions.find(i => i.pc === 15)?.opcode).toBe(n.SETLIST);
    expect(result === input).toBe(variant !== "same suffix");
  },
);

it.skipIf(!process.env.LUVEX_NATIVE_LUAU)(
  "observes one ordered producer call per branch and keeps interior nils in its open result",
  () => {
    const n = Opcode;
    const input = proto({
      numParams: 1, isVararg: true, constants: [
        {kind: "string", value: "produce"}, {kind: "string", value: "argument"},
      ],
      instructions: [
        abc(n.PREPVARARGS, 1), abc(n.NEWTABLE, 1), 4,
        ad(n.JUMPIF, 0, 11),             // 3 -> 15
        abc(n.GETGLOBAL, 2), 0, abc(n.GETGLOBAL, 3), 1, ad(n.LOADN, 4, 7),
        abc(n.CALL, 3, 2, 2), abc(n.CALL, 2, 2, 0), abc(n.SETLIST, 1, 2), 1,
        ad(n.JUMP, 0, 10),               // 13 -> 24, plus dead padding.
        abc(n.NOP),
        abc(n.GETGLOBAL, 2), 0, abc(n.GETGLOBAL, 3), 1, ad(n.LOADN, 4, 9),
        abc(n.CALL, 3, 2, 2), abc(n.CALL, 2, 2, 0), abc(n.SETLIST, 1, 2), 1,
        abc(n.RETURN, 1, 2),
      ],
    });
    const {module} = decode(input);
    const normalized = shareOpenListLanes(module.prototypes[module.mainProtoId]!);
    expect(normalized.instructions.find(i => i.pc === 10)?.jumpTarget).toBe(21);
    const emitted = sourceOf({...input, instructions: Array.from(normalized.code)});
    const dir = mkdtempSync(join(tmpdir(), "open-list-"));
    try {
      const file = join(dir, "observe.luau");
      writeFileSync(file, `
local function argument(x) print("arg", x); return x end
local function produce(x) print("call", x); return x, nil, x + 2, nil end
local function reconstructed(value, ...)
${emitted}
end
for _, p in {false, true} do
    local t = reconstructed(p)
    print("result", t[1], t[2], t[3], t[4])
end
`);
      const run = spawnSync(process.env.LUVEX_NATIVE_LUAU!, [file], {encoding: "utf8"});
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      expect(run.stdout.trimEnd()).toBe(
        "arg\t7\ncall\t7\nresult\t7\tnil\t9\tnil\narg\t9\ncall\t9\nresult\t9\tnil\t11\tnil");
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  },
);

it.each(["same following setup", "different following setup", "later poll"] as const)(
  "shares an append only with the same following allocation and ordinary exit (%s)", variant => {
    const n = Opcode;
    const { module } = decode(proto({
      numParams: 1, isVararg: true, constants: [{kind: "string", value: "produce"}],
      instructions: [
        abc(n.PREPVARARGS, 1), abc(n.NEWTABLE, 1), 4,
        ad(n.JUMPIF, 0, 10),       // 3 -> 14
        abc(n.GETGLOBAL, 2), 0, ad(n.LOADN, 3, 7), abc(n.CALL, 2, 2, 0),
        abc(n.SETLIST, 1, 2), 1, abc(n.NEWTABLE, 2), 0, abc(n.MOVE, 3, 1),
        ad(variant === "later poll" ? n.JUMPBACK : n.JUMP, 0, 10), // 13 -> 24
        abc(n.GETGLOBAL, 2), 0, ad(n.LOADN, 3, 9), abc(n.CALL, 2, 2, 0),
        abc(n.SETLIST, 1, 2), 1, abc(n.NEWTABLE, 2), variant === "different following setup" ? 1 : 0,
        abc(n.MOVE, 3, 1), ad(n.JUMP, 0, 0),
        abc(n.RETURN, 1, 2),
      ],
    }));
    const input = module.prototypes[module.mainProtoId]!, output = shareOpenListLanes(input);
    expect(output.instructions.find(i => i.pc === 6)?.d).toBe(7);
    expect(output.instructions.find(i => i.pc === 16)?.d).toBe(9);
    expect(output.instructions.find(i => i.pc === 7)?.jumpTarget).toBe(variant === "same following setup" ? 17 : undefined);
    expect(output === input).toBe(variant !== "same following setup");
  },
);
