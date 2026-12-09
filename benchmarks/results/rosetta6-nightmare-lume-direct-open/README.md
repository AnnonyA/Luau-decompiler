# Nightmare Libraries: direct open argument join

Focused stock replays; not a new Nightmare tier score.

- Base: `41f9d0a3637f7458a46ea30074442387f0a6e4d9`. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, stock adapter in series.
- `lume/O0g2+x6+o2`: identical bytecode, SHA-256 `bc4b7b282565594a5b781c3cda3e2084cbac422236fe17fa4101140ae7571a87`, verified with `cmp`. [Base](lume-baseline.json) recompiles but prints 0 of 314 expected lines. The module loses the iterator's state and control values and calls `next` with nil.
- The normalized producer in prototype 8 has two identical open `CALL A22 B2 C0` arms at 831 and 833. Their consumer at 834 has open arguments and one fixed result. Redirect the fallthrough producer to the intact, already targeted producer only if both arms are owned by the same direct truthiness split and have no other work. A fixed consumer or captured result window still uses the existing rules.
- [First stock replay](lume-stock.json) and [repeat](lume-repeat.json) are both 1/1 (42.4 s and 44.1 s total, including original preparation). [Bump O0g2+x6+o2](bump-control.json), exact SHA-256 `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607`, stays 1/1 on the same engine.
- The native regression exercises the effectful evaluation of the guard, zero and four results including trailing nil, and two intentionally scalar controls. No changes to the suite or limits.
