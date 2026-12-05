# Rosetta 6 Nightmare: native loop exits, open call packs and dispatcher refresh

- Baseline LUVEX `47afc2e2fd38785bc750e032dee06fef4b27465b`. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`.
- Case: `events/O2g2+x7+o4`. The runner supplied the same exact bytecode on both sides, SHA-256 `2763a4ad8305c894204b96ab56450cc346d17c7a1ff82a6004c79d0022aea899`. The wrapper checks its hash and compares it byte-for-byte to the frozen input before calling the stock adapter.
- Before: emitted Luau returned normally, printing none of the two expected lines. After: both lines match in order (the Player2 join message and the stock infinite-yield warning) and the final observation matches too: `rosetta: the main chunk yielded and nothing resumed it`. Despite the benchmark's error label for that observation, this is the original's expected behavior, not a timeout fix.

| Paired subset | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O2g2+x7+o4](events-o2-paired.json) | events, closures, dead_code, numbers | 3/4 | 4/4 |
| [O1g1+x6+o4](events-o1-paired.json) | captured_args, dead_code, strings | 3/3 | 3/3 |
| [O0g1+x7+o1](events-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Focal sample** | | **14/15** | **15/15** |

- A scalar-only external detour can be removed when it enters the same loop header and each differing temporary is definitely overwritten before observation. No stack initialization is assumed. Native numeric entries can share identical closure-value exits or duplicate truth-tested exit setup, with the real numeric latch kept.
- Identical producers with different argument setup can share the same open call before its open consumer, preserving zero results and nils in multi-return. The dispatcher redirects a native backedge to the identical full record refresh without moving the state write or losing the poll. This prevents a callback's capture lookup from falling into the next instruction's write.
- Validation: TypeScript build, whitespace check, and 219 tests across 17 files with native Luau execution enabled. New positive fixtures exercise both selector states, captures, native packet effects and zero or multiple results. Negative controls keep distinct captured slots, live scratch, argument arity, poll edges and field keys separate. All 14 previous paired passes were retained.

This is a focused behavior sample, not the official full Nightmare score. No Rosetta, profile, limit, scoring or timeout changes, no separate Obfuscated run and no merge to main.
