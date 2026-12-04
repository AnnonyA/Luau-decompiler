# Rosetta 6 Line Exact: LUVEX 1090d95

| Measurement | Result |
|---|---:|
| Official Line Exact score | **1,263 / 1,264 (99.92%)** |
| Original inputs excluded by Rosetta | 2 |
| Identical output on the repeat | 1,263 / 1,263 |
| Exact observable call traces, on passing rows | 1,237 / 1,263 |

[Complete official GitHub Actions measurement](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47334258460/job/145045462361) · [Raw report](luvex-line-exact.json) · [Provenance](provenance.txt) · [Report checksum](report.sha256)

The unchanged `line-exact` tier from Rosetta revision `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, suite `4e9ce9c78d9daf78`, measured LUVEX `1090d950c9fcdb162df1b61d095080f6a8cd67ba`. No Obfuscated tier was run.

All four previously failing O0 profiles of `nasty1589` and `nasty25879` now pass the full tier. The remaining mismatch is `seed24713/O1g1+l1`: reconstructed output stopped after 51 lines instead of 65. The previous and current engines emitted byte-identical source for the identical frozen input. Four additional bounded, stock-adapter A/A checks found one pass and one original excluded for memory in each pair. The label that passed switched across runs. These targeted checks explain the variable eligibility; they are not a full-tier pass and do not make the official score 100%.

Frozen input SHA-256: `a8e844fded1a0821c82b02f0f2819c3bf166b6d97494d20ee6a0629df0bda189`.

Identical emitted source SHA-256: `3d59a3dd09cf268afb6397d0dc75da6fee8d6fff3b8073cbfe5cbb75fe1f0fe7`.

The [comparison](against-84872fc.json) retains the stock outcome labels, including the fluctuating memory result.
