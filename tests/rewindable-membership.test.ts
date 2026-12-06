import { expect, it } from "vitest";
import { RewindableMembership } from "../src/reconstruct/RewindableMembership.ts";

it("restores sibling-arm membership after nested emission and local unmarking", () => {
  const marks = new RewindableMembership();
  marks.add(7).add(9);
  const outer = marks.checkpoint();
  marks.add(15);
  marks.delete(7);
  const inner = marks.checkpoint();
  marks.add(15).add(-2);
  marks.clear();
  marks.add(300);
  marks.rewind(inner);
  expect(new Set(marks)).toEqual(new Set([9, 15]));
  marks.rewind(outer);
  expect(new Set(marks)).toEqual(new Set([7, 9]));
  marks.add(400);
  const next = marks.checkpoint();
  marks.delete(400);
  marks.rewind(next);
  expect(marks.has(400)).toBe(true);
});
