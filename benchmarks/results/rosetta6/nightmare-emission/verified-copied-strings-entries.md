# Rosetta 6 Nightmare: shared native entries for strings

- Baseline: `82fd2e46ac0c7c97dfcd868719784c08026cb8dd`.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, matching Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`. No change to cases, profiles, limits, adapter or scoring.
- Target: `strings/O1g1+x6+o4`; exact runner bytecode SHA-256 `fd8f89a288c99d49dccc0c4f00c51d7904e67d3f3c6cd095df067e445f862b0d`. The two engine invocations used a wrapper that hashes and byte-compares each input to the frozen copy before calling the unchanged adapter.
- Before: emitted 181 lines of Luau and returned without any of the eight expected output lines. After: eight exact lines, normal return. Direct byte-for-byte stdout comparison against the input bytecode SHA-256: `f7536351dd2c2b17c6d112d965d4403d18292182599af096f2343ee79c14c008`.

| Paired subset | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O0g1+x7+o1](strings-paired-o0.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| [O1g1+x6+o4](strings-paired-o1.json) | captured_args, dead_code, strings | 2/3 | 3/3 |
| [O2g2+x7+o4](strings-paired-o2.json) | dead_code, numbers | 2/2 | 2/2 |
| **Total focal sample** | | **12/13** | **13/13** |

The encoded program split native loop entries across equivalent copies. In the numeric loops, align the exact FASTCALL import/fallback or NAMECALL sequence, arithmetic and table write; keep the native step, check both reader exits and retain different callback or return-count lanes. In the dispatch loop, compare the duplicate field read before entering the cycle, so no lookup runs twice. In the ordered loop, share exact predicates only when both successor paths remain identical, then compact once so ordinary jump shims do not split the backedge.

Validation: TypeScript build, `git diff --check`, 191 tests across 15 focused files with Luau execution enabled. Three new numeric equivalence tests fail on the base; all nine legitimate numeric alternatives pass on both engines. The method fixture executes the emitted Luau with a stateful receiver: exactly one call per iteration, in order, with intact receiver/arguments and table results. Eight cycle tests cover equivalent entries plus differing lookups, receivers, comparison operands, exits and interruptible backedges.

This is not the full Nightmare report. The separate Obfuscated tier was not run. No change to the official runner or other Dot's branch.
