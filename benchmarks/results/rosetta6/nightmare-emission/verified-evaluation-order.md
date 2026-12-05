# Nightmare: reconstruct nested numeric entries, pretests and open table packs

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `703dc4399a832716e8f74cff138e9a661bfc7fd8`. Candidate is this commit.

`evaluation_order/O0g1+x7+o1`, frozen bytecode SHA-256 `f6fb117f66434c90f16c5c5ac6ca39ed4b1710ce10f7daa82a2a97480700c2ae`. Before and after the adapter checked the SHA-256 and exact bytes before invoking the unmodified stock adapter. [Before](evaluation-order-before.json), [after](evaluation-order-after.json).

| Case | Before | After |
| --- | --- | --- |
| evaluation_order | Mismatch, no output | Pass, all 24 expected rows |
| inlining | Pass | Pass |
| closures | Pass | Pass |
| control_flow | Pass | Pass |
| dead_code | Pass | Pass |
| nan_comparisons | Pass | Pass |
| numbers | Pass | Pass |

Same seven frozen inputs: **6/7 → 7/7**, a focused stock check, not an official full Nightmare result. Control hashes are linked from the previous paired reports in this directory.

- Match the outer copied lookup, identical fixed-arity CALL and equality test. A matched call invalidates prior scratch values above its base; a matched pair only retains equality of corresponding prior slots, not old truth facts.
- On a second bounded pass, match the inner copied ordered pretest and pair the zero-trip/normal exits only when both truth lanes lead to the same native destinations. Both branch operands and effects stay in order.
- Redirect copies of the repeated decoding pretest itself, including incoming edges that bypass its first selector. The first trip jumps to the comparison after the increment; subsequent trips still reach the original increment.
- Keep a proved private fixed array prefix when an open tail starts at a nonzero offset (normalized PC 1631, with the prefix at PC 1593). Keep the keyed arity field with its open vararg tail only when the keyed CALL has its own adjacent, non-merged argument pack. The latter restriction is necessary: a broader trial regressed the previously passing `control_flow` case and was rejected.

Build and 124 focused tests passed. Five added positive checks fail on the parent and pass on the candidate. Controls preserve distinct branch destinations, distinct register inputs, fixed tails, holes, branch effects and the original open argument counts. No changes to Rosetta, runner, cases, profiles, limits or score; no separate Obfuscated run.
