# Libraries: preserve the inner cycle across equivalent entry packets

Candidate engine `e18d4f727140571561cc4f9817f05b0f16e88d6a`, tree
`5f7169a65e22eb4c48a867923b92ebb3c83bd504`; preceding engine tree is
`c19fbd067e858b68ed15d10da8ef45c320b8c99d`. Rosetta
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747; unchanged stock
runner and AnnonyA adapter. This is focused evidence, not an official run.

**Tween / O0g1+x7+o1** (SHA-256
`c37ceaa038b4a4e281edc35d79449150378206b84bf0685b8d441b16f160c77f`):
stock mismatch (0 lines, expected 51, nil call) → **pass twice** (51/51
lines, correct termination). Each candidate invocation first compared the
input byte for byte with the same frozen baseline input.

In prototype 28, the peeled entry before original PC 5408 and both
alternatives of the cycle header at original PC 6604 perform the same MOVE
transfer before reaching the common body at original PC 6750. The old
reconstruction omitted later trips and tried to call the uninitialized
loop-exit producer. The transform requires a shared body and proves that
both truth-selector arms carry the entire same register state, including
intermediate overwrite ordering. Comparisons, calls, effects and loop
polls are unchanged. It rejects paths with differing copied arguments,
captures by reference to copied slots, or a protected instruction span.

Native targeted tests: **15 passed**; TypeScript build succeeded. The new
runtime test checks effect order, multiple iterations, and zero trips.
Nine stock controls kept their passes: Bump, Promise, t, JSON and Signal
at O0g1+x7+o1; Signal and Option at O2g1+x7+o3; and Middleclass and Option
at O1g2+x6+o3. Fun, Inspect, TableUtil, Option O0g1 and Middleclass O2g1
continue to mismatch; there are no new decompile or recompile failures
among the sampled profiles.

Cumulative: **10 historical Libraries mismatch rows recovered in focused
checks**; the last complete official report is still **13/57** eligible.
No changes to Rosetta, benchmarks or limits, no separate Obfuscated tier,
and no merge into main.
