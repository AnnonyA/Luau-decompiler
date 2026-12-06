# Rosetta 6 Nightmare: closure readers and ordered loop entries

- Engine baseline: `4143fd591ae5fe4811fb43050c26632bf12919bc`; Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`.
- Case: `closures/O2g2+x7+o4`, exact runner bytecode SHA-256 `5e1bf33927917d257e878acf30fa25e613de13d13c5040c69a2800b7b2e9b91b`. The same wrapper SHA-checks and byte-compares each input to the frozen copy before invoking the unchanged adapter.
- Before: valid emitted Luau returned with **0 of 4 lines**. After: all **4 lines exact**, normal return, including the reset result, memoized recursion and the per-iteration capture. Direct byte-for-byte stdout matched, SHA-256 `7154588ea7f3977eec9a84d1d8341cedddd192920c7c001d4faf92606e5d5ecf`.

| Paired subset | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O2g2+x7+o4](closures-o2-paired.json) | closures, dead_code, numbers | 2/3 | 3/3 |
| [O1g1+x6+o4](closures-o1-paired.json) | captured_args, dead_code, strings | 3/3 | 3/3 |
| [O0g1+x7+o1](closures-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Total focal sample** | | **13/14** | **14/14** |

The changes preserve split entry/exit packets rather than moving user operations: a bounded scalar proof can show a first trip cannot reach its backedge; the reader can rejoin a two-word lookup or the matching field test and both of its successors before a numeric step; the dispatcher can share the full identical refresh packet without duplicating reads; and duplicated short-circuit entry tests can share the native cycle when their extra temporary is dead on both successors. A failed experiment that only unfolded the early escape generated nearly 80,000 lines and still failed; it was not shipped in isolation.

Validation: TypeScript build, git diff whitespace check and **204 tests** across 17 files with native Luau execution enabled. The new two-word lookup regression fails at the baseline while both new legitimate alternatives (different field and observed scratch) pass on both. Tests also cover unknown guard changes, a live backedge, effect order, distinct fallback destinations and exact clause behavior for both selector states. This is a focused behavior report, not the official full Nightmare score. No change to Rosetta, workflows, limits or the other Dot's branch, and no separate Obfuscated run or merge.
