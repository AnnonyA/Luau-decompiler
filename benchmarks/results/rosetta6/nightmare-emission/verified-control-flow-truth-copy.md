# Nightmare: preserve open array owners through truth-only copies

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `3027d169a1ddf9e630d68337208e5b054dfd96a5`. Candidate: this commit.

The stock adapter received the same frozen `control_flow/O0g1+x7+o1` input, SHA-256 `949538b838325314dfcf0097c7e5b929b3c559ce535de78fde574ec1523e65e9`. Its input was checked by SHA-256 and `cmp` before invoking the adapter. [Baseline](control-flow-truth-copy-before.json) and [candidate](control-flow-truth-copy-after.json) are unmodified stock result files.

| Case | Before | After |
| --- | --- | --- |
| control_flow | Mismatch: no output, nil call | Pass: all six rows |
| closures | Pass | Pass |
| dead_code | Pass | Pass |
| nan_comparisons | Pass | Pass |
| numbers | Pass | Pass |

Same five inputs: **4/5 → 5/5**, not an official full Nightmare result. The controls have the same hashes as in the previous [closure](verified-closures-guard-effects.md), [nan comparison](verified-nan-array-owner.md) and [original paired](paired-o0g1-x7-o1.json) reports.

In proto 17 the owner allocation is PC 1811 and the open fills are PCs 1834 and 1841. The array was copied to scratch at PC 1827 to test its truthiness, not its identity. The backward edge from the physically later scratch block was acyclic; bytecode address order alone did not prove that. The private-owner proof now uses a bounded predecessor traversal with cycle detection, and allows a table copied to scratch only if all subsequent live uses of that copy are truthiness tests. It rejects identity uses, implicit pack reads, or open reference cells; a real overwrite ends a path. The consumer now receives the iterator in place of nil.

Build and 102 focused tests passed. The added native fixture with a truth-only copy and an acyclic backward layout edge fails on the baseline for an open tail; both branches retain the original effects and three results including nil afterward. The corresponding fixed-tail control passes both versions. No changes to Rosetta, profiles, cases, limits, runner or score; no separate Obfuscated run.
