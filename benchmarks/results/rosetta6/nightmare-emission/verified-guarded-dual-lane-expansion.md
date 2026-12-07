# Nightmare O0g1: second sample for guarded numeric wrappers

Engine unchanged from the [first sample](verified-guarded-dual-lane.md):
base `dd1139dfb714ae4be60d661ad0b617b37f782ace`,
candidate `12a4db05bb55dec33b86abcb354ab3c7cd266026`. Stock Rosetta
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, exact profile
`O0g1+x7+o1`. Each candidate used the bytecode frozen during its stock
base check, compared byte for byte before decompiling. No compiler,
runner, case, profile, limit or scoring change. No full Nightmare or
separate Obfuscated run.

| Case | Frozen bytecode SHA-256 | Base → candidate |
|---|---|---|
| Inventory | `c59c972493cedaa3056121a857025e57519f4f86d9155a0bb7a12561e376b922` | 0/7 → 7/7 and same return state; repeated |
| Operators | `f3e48cb60dc6ceeeb6a0e366c522ed624b5067f11b65ec0effcacc510d6efe79` | 0/35 → 35/35 and same return state; repeated |
| Error Paths | `4b649970f7b57a5ea1d32c6790a7c10018ad583e69aae394ef365891eb5f927c` | 0/36 → 0/36, mismatch |
| Loop Closures | `53fb14295e2d549252485bcd893c1ac25139f0b8399e9411a4043c67cfdf25f9` | 0/12 → 0/12, mismatch |
| Readability | `e81aa45a25a44e2286e7156de5e819febf30eba145e7ac43f8e858abf29a0d7c` | 0/7 → 0/7, mismatch |
| Roblox Inventory | `05ce0c22d72741f934827460c44bb010052de95f0543b8b5be655eba6b523914` | 0/15 → 0/15, mismatch |

The second sample improved from **0/6 to 2/6**, with no new failure to
decompile or recompile. These are two additional distinct passes on top of the
original four, **6/12** across the two targeted samples, not an estimate of the
whole suite. The previous 27 paired controls apply to this unchanged engine.

[Stock checks and independent repeats](verified-guarded-dual-lane-expansion-checks.json).
