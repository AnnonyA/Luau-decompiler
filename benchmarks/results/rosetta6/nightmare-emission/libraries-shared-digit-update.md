# Libraries: recover shared digit accumulation in two decoders

Engine `e4f98c54f11452fd8818be210413fdb890034eff`, tree
`dbb18eec8054113fc548ef4a8ca66d81bd242e8a`; baseline
`8d9ad5b9499aac960a1ca3bece10c1287ab7db86` (report head `6206d938`).
Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
Focused stock replays only; byte-for-byte comparison against the
frozen original input before every candidate invocation.

| Library | Profile | SHA-256 | Before → after |
| --- | --- | --- | --- |
| Inspect | O0g1+x7+o1 | `b6abb14b1d2df920291d97d0d141477e4c1e9582e14092510289364bd3309e2f` | 0 → 48/48 lines, pass twice |
| TableUtil | O0g1+x7+o1 | `c7f5365c40991e615fb3476c4315f641c149b96841f72487baec65145d44afb8` | 0 → 40/40 lines, pass twice |

Two ways of selecting the current operand in the inner numerical
loop run copies of the same setup before the shared accumulator update.
In the old output, the non-padding path could skip the accumulator
update, producing zero bytes that were later used as environment keys.
Rather than assigning expected keys, the new pass proves identical
non-effectful setup from two points in the same numeric loop. It follows
both outcomes of matching tests, preserves the branch-local value and
rejects different writes, effects or protected instructions. It leaves
the shared arithmetic, backedge and call sequences untouched.

In TableUtil p30, original PC 5358 rejoins PC 128. In Inspect p32,
original PC 890 rejoins PC 5014. The new tests exercise both inputs,
zero loop trips and a legitimately distinct setup value.
The TypeScript build and 20 native-targeted tests passed. Eleven
already-passing Libraries controls kept their passes. Option O0g1 and
Middleclass O2g1 are still behavior mismatches, not decompile timeouts.

Thirteen historical Libraries mismatch rows have now passed focused
checks. The last complete official Libraries result is still 13/57.
No Rosetta, profile, limit, input or scoring edits, no separate
Obfuscated tier and no merge into main.
