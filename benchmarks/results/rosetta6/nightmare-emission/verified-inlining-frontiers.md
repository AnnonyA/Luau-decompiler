# Nightmare: recover numeric entries and a branched loop exit

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Engine baseline `67bb0a9c522774afd3c7f92db21949949e197c49`; candidate is this commit.

`inlining/O0g1+x7+o1`, bytecode SHA-256 `fd27b0a1ef7b4022435eb6f231bac9dc9b04b16e362ddbca2048484aed19149f`. The before/after adapter verified the SHA-256 and compared against the same frozen input before invoking the stock adapter. [Before](inlining-frontiers-before.json), [after](inlining-frontiers-after.json).

| Case | Before | After |
| --- | --- | --- |
| inlining | Mismatch: no output | Pass: all five expected rows |
| closures | Pass | Pass |
| control_flow | Pass | Pass |
| dead_code | Pass | Pass |
| nan_comparisons | Pass | Pass |
| numbers | Pass | Pass |

Same six frozen inputs: **5/6 → 6/6**, a focused stock result, not an official full Nightmare run. Control input hashes are recorded in the preceding paired reports in this directory.

Three independent defects in prototype 26 affected this case:

1. The first route to the outer numerical loop duplicated a table lookup and fixed scalar call. Match their ordered effects, exact arguments, result slots and continuation, including scratch liveness; the distinct zero-trip exit is untouched. In isolation the loop is emitted, but the remaining body still times out when executing.
2. The inner numeric prep could not find its real header across a truth test with identical target and fallthrough. Recognize that adapter only for an already-held or inert value, not an effectful producer deferred to the test. This removed the invalid non-progressing loop.
3. The padding path was emitted as an early break before its effects. Keep the bounded acyclic exit region only when every branch reaches the same loop follow and the region has work. The continuation now sees the full value rather than a truncated string.

Build and 115 focused tests passed. Added native comparisons for the copied access, same-destination prep and converging exit; their targeted positive checks fail on baseline. Controls include a genuinely different callee, a loop without the adapter, and an exit without observable work. No Rosetta inputs, limits, runner or scoring changes and no separate Obfuscated run.
