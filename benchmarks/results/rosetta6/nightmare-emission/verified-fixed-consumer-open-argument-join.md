# Nightmare O0g1: open arguments at a fixed-result call

- Base engine `12a4db05bb55dec33b86abcb354ab3c7cd266026`.
- Candidate `5a0d94910ce6c125a2a1685a10218304a75c07ac`, tested engine tree
  `d854d37b5d25c9353d7bdccbd1d5f0afdde6a2ca`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
- Case: `generalized_iteration/O0g1+x7+o1` on frozen SHA-256
  `036df5366531a915a1bde2b8ef69ee80e8d8c6bd24c595fdbb73fd812797cd94`.

The stock comparison used identical bytecode for both decompilers, verified by
SHA-256 and `cmp` before the unchanged adapter. This is a focused replay, not a
Nightmare score. No benchmark, cases, profiles, limits, adapter, or scoring was
changed, and the separate Obfuscated tier was not run.

## First wrong value

The previous engine restored the outer loop but emitted 10 of 29 lines before
a table argument became nil. Raw native stepping on the frozen bytes showed
that prototype 25's call at original PC 4136 (open arguments, one result)
receives **an iterator function, the state table, and nil** from the open
producer at PC 2819. The other guard route uses the identical producer
opcode and registers at PC 6075. Both arm prefixes are intentional: they set
a different input before that call.

The previous reconstruction emitted the shared consumer around an
`if`-expression containing the two producer calls. Luau adjusts that
expression to one value. The only function was then stored in the iterator
pack and subsequent reads did not see the table. The fix shares the
producer instruction at the converging edge, without moving either argument
setup or changing the outer result count. Both calls remain adjacent as an
open packet. It uses the existing packet checks for captured registers,
native skip ranges, identical producer words, and inert jump adapters.

The native regression fails on the previous engine (consumer observes one
argument) and passes on the candidate (three arguments, including an interior
nil). It checks effects and order for both branch arms and one result at the
outer return boundary. The control uses an explicitly one-argument consumer
and still receives exactly one.

Stock: 10/29 to 29/29 matching lines and identical Returned, in two independent checks. The first paired batch went from 2/3 to 3/3. All 33 additional previously passing cases/profiles passed both engines, including the six new guarded-wrapper cases. The TypeScript build and 70 focused tests across 14 files passed with the native VM configured.

[Stock results and paired controls](verified-fixed-consumer-open-argument-join-checks.json).
