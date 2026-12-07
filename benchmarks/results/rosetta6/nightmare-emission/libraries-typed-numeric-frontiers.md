# Nightmare Libraries: prove numeric entry frontiers before rejoining them

Focused behavior results, not a new official Libraries percentage.
Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
Base engine `5a0d94910ce6c125a2a1685a10218304a75c07ac`;
candidate `8fae12bec6e51ea0fbfd14d967a889161623f94a`, tree
`e862a14a407ea780bfaf4e0122afb29457909b89`. Cases, profiles, limits,
scoring and stock adapter unchanged. No separate Obfuscated run.

| Library/profile | Exact frozen SHA-256 | Before → after |
|---|---|---|
| JSON / O0g1+x7+o1 | `213d1f0b0d8cc264cf928c028bcabb27c3f491234e9c2ca444c3754b1364d01c` | 0/14 → 14/14 with identical exit state, repeated |
| Signal / O2g1+x7+o3 | `23d80e309a9976b512bfbbc2dac385187cc873167fffcad371ae7e21e230d495` | 0/12 → 12/12 with identical exit state, repeated |

The stock adapter received byte-identical inputs after a SHA-256 lookup and
`cmp` against the archived blob. Option / O0g1+x7+o1 is still a 0/46 mismatch,
not a timeout or new refusal.

A shuffled first-trip entry and the native latch may run the same table
read, type-test call, and comparison with physically different temporary
copies. Joining them without proving equality can select the wrong callee
or skip an effect; retaining both as separate first and later paths can
also inflate the source. The new pass uses a bounded paired proof: it
tracks branch truth facts and matching values, requires every effect
to be synchronized with the same ordered operands, and accepts a shared
location only when any unequal scratch is proved unread before overwrite.
Certified open tails supply their own values; fixed prefixes still read
their original slots. Open reference captures are conservatively excluded.

The native regression checks one indexed read and one callback per
iteration, with distinct entry-local copies and a zero-trip path. Negative
controls keep different indices and observable scratch separate.

Both stock passes repeated. The 7 paired controls retained their passes (two Library profiles and five previous Cases). TypeScript build and 16 native-configured tests passed across five files.

The [baseline Libraries sample](libraries-priority-baseline.md) had already
reproduced Signal / O0g1 and Option / O2g1 on the base. The unchanged official
Libraries score is 13/57; these two additional focused gains do not replace
a full reference score. [Stock checks](libraries-typed-numeric-frontiers-checks.json).
