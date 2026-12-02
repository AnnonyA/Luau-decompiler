import { expect, it } from "vitest";
import { abc, ad, Opcode, proto, ret, sourceOf } from "./helpers.ts";

it.each(["private table", "observed table", "different allocation"] as const)(
  "reuses the list binding only when both allocations are equivalent and private (%s)", variant => {
    const source = sourceOf(proto({
      numParams: 4,
      instructions: [
        ad(Opcode.JUMPIF, 0, 5),
        abc(Opcode.NEWTABLE, 4, 0, 0), 1,
        variant === "observed table" ? abc(Opcode.MOVE, 3, 4) : abc(Opcode.NOP, 0, 0, 0),
        ad(Opcode.JUMP, 0, 3), ret(),
        abc(Opcode.NEWTABLE, 4, 0, 0), variant === "different allocation" ? 2 : 1,
        ad(Opcode.JUMPIF, 1, 6),
        abc(Opcode.MOVE, 5, 2), abc(Opcode.LOADB, 6, 0, 0), abc(Opcode.CALL, 5, 2, 0),
        abc(Opcode.SETLIST, 4, 5, 0), 1, ad(Opcode.JUMP, 0, 5),
        abc(Opcode.MOVE, 5, 2), abc(Opcode.LOADB, 6, 1, 0), abc(Opcode.CALL, 5, 2, 0),
        abc(Opcode.SETLIST, 4, 5, 0), 1,
        variant === "observed table" ? abc(Opcode.RETURN, 3, 3, 0) : abc(Opcode.RETURN, 4, 2, 0),
      ],
    }));
    const store = source.match(/^(\w+) = if not \w+ then \{ \w+\(false\) \} else \{ \w+\(true\) \}/m);
    if (variant === "private table") {
      expect(store).not.toBeNull();
      expect(source).toContain(`return ${store?.[1]}`);
    } else {
      expect(store).toBeNull();
    }
  },
);

it.each(["unrelated tail", "observed tail"] as const)(
  "finishes the original private list before trailing work (%s)", variant => {
    const source = sourceOf(proto({
      numParams: 3,
      instructions: [
        abc(Opcode.NEWTABLE, 4), 1, ad(Opcode.JUMPIF, 0, 8),
        abc(Opcode.MOVE, 5, 1), abc(Opcode.LOADB, 6, 0), abc(Opcode.CALL, 5, 2, 0),
        abc(Opcode.SETLIST, 4, 5, 0), 1,
        variant === "observed tail" ? abc(Opcode.MOVE, 3, 4) : ad(Opcode.LOADN, 3, 7),
        ad(Opcode.JUMP, 0, 8), ret(),
        abc(Opcode.MOVE, 5, 1), abc(Opcode.LOADB, 6, 1), abc(Opcode.CALL, 5, 2, 0),
        abc(Opcode.SETLIST, 4, 5, 0), 1, ad(Opcode.LOADN, 3, 9),
        abc(Opcode.NOP, 0),
        abc(Opcode.RETURN, 3, 3),
      ],
    }));
    const assignments = [...source.matchAll(/^\s*(\w+)\s*=\s*\{\s*\w+\((?:true|false)\)\s*\}/gm)];
    if (variant === "unrelated tail") {
      expect(assignments).toHaveLength(2);
      expect(assignments[0]?.[1]).toBe(assignments[1]?.[1]);
    } else {
      expect(assignments.filter(match => match[1] === assignments[0]?.[1]).length).toBeLessThan(2);
    }
  },
);
