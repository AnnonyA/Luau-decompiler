# Libraries: keep private list prefixes across alternative allocations

Engine: `3244a91ec3ed833a43c7d93b2541d05981efd455`, tree
`004b209bc6aac25a1af185de1e93f099419ef182`. Direct comparison against
`8fae12bec6e51ea0fbfd14d967a889161623f94a` (tree-equivalent evidence parent
`c24bab4ebc1904b46987dc0140ecd26a41988633`).
Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747. These
are focused checks using the unchanged Rosetta check runner and AnnonyA
adapter, not an official Nightmare run. Each replay used byte-for-byte
comparison against the frozen stock input before the candidate was called.

| Case | Profile | Input SHA-256 | Before → after |
|---|---|---|---|
| Bump | O0g1+x7+o1 | `a49e8d3807e1df6ab6606d150d9994430f034c0f8b4f778e41734b88fd8fbac4` | 0 → 60/60 lines, pass twice |
| Promise | O0g1+x7+o1 | `93cb0b8db120dab02e5e3788102210d3caa399cb46c222a7709c0678511648fa` | 0 → 104/104 lines, pass twice |
| t | O0g1+x7+o1 | `dbefe4c8e5e817a7848769d99608ac65b76201accba79c2c2bdc9579e8efb2c0` | 0 → 36/36 lines, pass twice |

A table register is defined by one of two equivalent private allocations.
Fixed list packets initialize its prefix before an open packet supplies
the tail. In Bump, both ways to supply slots 49+ lost the tail before the
table was captured. The proof now checks both incoming allocation blocks,
array sizing, and every path between allocation and the open packet. Any
observation, capture, unknown open span, or write outside the fixed prefix
rejects the transformation. This retains the original evaluation order and
the open call's full arity rather than guessing its result count.

All six already-passing Libraries controls remained passes: JSON/O0g1,
Signal/O0g1 and O2g1, Option/O2g1, plus the two O1g2 rows below. Fun and
Tween remain mismatches, not decompilation or compile failures.
The new synthetic regression failed on the previous engine (dropped
prefix and open results); the fixed engine passed all 13 targeted native
checks, including the observing-arm and different-sizing rejection tests.
TypeScript build passed.

The seven-profile census found two independent recoveries **already
present** before this engine change: Middleclass/O1g2+x6+o3
(`162efbcd5815dd050b79583855294f5e4bbadbbc66521157e66ae87e12314bb2`)
and Option/O1g2+x6+o3
(`78de34923c3e8efb57ec7107a5008619e76ce01997a13e10cc58dadd4f9bd855`).
They passed on both baseline and candidate and were confirmed in a
second stock replay. They are not attributed to the list-prefix patch.

Altogether nine distinct official-mismatch rows have now passed focused
stock checks; the last complete official Libraries score remains 13/57.
The other Dot owns the combined official run and the timeouts. No
Obfuscated tier, no harness, input, profile, limit or scoring edits, and
no merge into main.
