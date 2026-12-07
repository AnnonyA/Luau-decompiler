# Nightmare O0g1: guarded numeric entry in the outer wrapper

Focused behavioral check, not a new official Nightmare score. Rosetta, its
stock adapter, inputs, profiles, limits and scoring are unchanged. The
separate Obfuscated tier was not run.

- Base engine `dd1139dfb714ae4be60d661ad0b617b37f782ace`.
- Candidate `12a4db05bb55dec33b86abcb354ab3c7cd266026`, tested tree
  `08b831192366190d2e79e307f3db4190794ef9a8`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
- Rows below are exact `O0g1+x7+o1` bytecode; the same bytes went to each
  build. The wrapper checks the frozen file by SHA-256 and `cmp` before
  invoking `adapters/annonya.sh`.

| Case | Frozen input SHA-256 | Before → after |
|---|---|---|
| Multiple Assignment | `b53bfd460224b78efdc58725eaf7b29d30d9e8f6e0bb7f0d5da2df7b04164263` | 0/12 → 12/12 and same return state |
| Pathfinding | `21db629f39443625d364fa9c4b7bcc2b669728647262e231a8b7782788e4454c` | 0/2 → 2/2 and same return state |
| Scopes | `4b50ac2847d256a81170ba86b8c89f0faac13f945439beb760e3f4addf4e7447` | 0/3 → 3/3 and same return state |
| Table Constructors | `88e5a3fed153ea4c6a9ca378e39f3f5536028beeed27ea72dc2e322466093024` | 0/9 → 9/9 and same return state |
| Generalized Iteration | `036df5366531a915a1bde2b8ef69ee80e8d8c6bd24c595fdbb73fd812797cd94` | 0/29 → first 10/29 exact, then invalid table argument; still mismatch |
| Builtins | `5f135e642fc883b1a27c0b2cc779f1afdd7ccd31e8d9b8b87ae79d16f06136f8` | 0/16 → identical emitted source and 0/16; still mismatch, not timeout |

All six initially returned without executing the main chunk. They lost the
outer numeric loop because the prep entered a selector, but the step
reentered one arm of that selector. The existing single-loop proof rejected
the whole wrapper if another numeric loop was present.

The extension pairs a unique guarded prep/latch and verifies the closed body
even with a nested loop. This preserves the original first-trip decision,
latch route, and native zero-trip and completed exits. It rejects an active
open result at the outer step, preserves native calls and nested iterator
instructions, and does not force one of the original branches. A fixed AST
node cost guard declines only this optional normalization before late source
cleanup; it reuses the same normalized module with those prototypes reverted.
Builtins would otherwise expand to roughly 653,000 nodes and time out; rollback
reproduced the base source byte-for-byte. This is protection against a new
cost regression, not a fix for Builtins.

Stock results: 0/6 to 4/6, then 0/4 to 4/4 on a separate repeat. All 27 paired controls retained their passes, including Loop Exits, Control Flow and Debug Names. TypeScript build and 183 focused tests across 12 files passed with the native Luau runner configured.

The next behavior investigation is the invalid table argument in Generalized
Iteration after its first ten matching lines. Builtins will need a less
expansive region recovery before a useful behavioral comparison.

[Stock check summaries](verified-guarded-dual-lane-checks.json).
