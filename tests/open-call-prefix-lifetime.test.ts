import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, ret, sourceOf, strings } from "./helpers.ts";

it.each([true, false])("evaluates an open-call prefix once before the branch (live: %s)", live => {
  const base = live ? 4 : 3;
  const source = sourceOf(proto({numParams: 1,
    constants: strings("sink", "sample", "mutate", "first", "second", "tag"),
    instructions: [
      abc(Opcode.GETGLOBAL, 1, 0), 0,
      ad(Opcode.LOADK, 2, 5),
      abc(Opcode.GETGLOBAL, 3, 0), 1,
      abc(Opcode.CALL, 3, 1, 2),
      abc(Opcode.GETGLOBAL, 4, 0), 2,
      abc(Opcode.CALL, 4, 1, 1),
      ad(Opcode.JUMPIFNOT, 0, 4),
      abc(Opcode.GETGLOBAL, base, 0), 3,
      abc(Opcode.CALL, base, 1, 0), ad(Opcode.JUMP, 0, 3),
      abc(Opcode.GETGLOBAL, base, 0), 4,
      abc(Opcode.CALL, base, 1, 0),
      abc(Opcode.CALL, 1, 0, 1), ret(),
    ],
  }));
  expect(source.match(/\bsample\(\)/g)).toHaveLength(1);
  expect(source.indexOf("sample()")).toBeLessThan(source.indexOf("mutate()"));
  const name = /local (\w+) = sample\(\)/.exec(source)![1];
  for (const pack of ["first", "second"]) {
    const args = new RegExp(`sink\\w*\\(([^\\n]+), ${pack}\\(\\)\\)`).exec(source)?.[1]?.split(", ");
    expect(args).toBeDefined();
    if (live) expect(args?.at(-1)).toBe(name);
    else expect(args).toHaveLength(1);
  }
});
