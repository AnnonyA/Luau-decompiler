# Libraries: recover Fun's numeric entry and private list prefix

Engine: `8d9ad5b9499aac960a1ca3bece10c1287ab7db86`, tree
`768f61186447ae47d305e10f307c212033670adc`, following numeric proof commit
`c5fbc73ec18d13c2f906c48211b84e3c2093b311`. Before:
`e18d4f727140571561cc4f9817f05b0f16e88d6a` or its report-only child
`3d76316c40aa9c8465803f7fbbf6c875d3ef6db0`.
Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.

**Fun / O0g1+x7+o1**, SHA-256
`36ce64beb0d39bdf306ad31fe859cb08e633fa4823f5193b4be868871cb3dae4`.
Byte-for-byte input comparison and the unchanged Rosetta check runner and
AnnonyA adapter. This is focused evidence, not an official run.

- Baseline: 0 of 250 expected lines; emitted Lua loops without progress.
- Numeric proof alone: the loop progresses; the next failure is that
  `select` receives nil from the lost list prefix.
- Both commits: two stock passes, 250/250 lines and normal termination.

The first proof intersects guaranteed truth facts across incoming paths
and rechecks newly feasible edges when a fact is lost. The joined analysis
is used only when the hot entry is already a target of the first-trip
truth selector; a broader experiment caused an Option decompilation
timeout and was discarded. The proof still rejects an observable scratch
register and retains the original instruction-work bound.

The second proof verifies successive intervals at fixed SETLIST packets
on the dominator chain of the open suffix. Each interval still rejects
table aliasing or capture, unknown observers and writes outside the
prefix. It shares the cumulative instruction budget, rather than
raising it for the longer initializer. The prefix and full open-tail
arity are retained from the bytecode; no values are guessed.

TypeScript build and 18 targeted native tests passed. All 10 prior Libraries passes held. Option O0g1 still emits and recompiles (mismatch, not timeout), and the other three unresolved cases remain mismatches. The two new positive proof regressions fail
on the previous engine; negative controls retain legitimate differences.

No separate Obfuscated tier; no Rosetta, profile, limit or scoring edits;
no merge. The complete official Libraries score remains 13/57.
