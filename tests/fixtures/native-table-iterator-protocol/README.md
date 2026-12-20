# Generic-table iterator protocol witnesses

These are LUVEX-authored programs. The checked-in bytes are the unchanged
output of Rosetta `4d2ac9e8c5287f27f151bc4ad2c67ad35f489093` with its
locked Luau 0.747 dependency and `rosetta compile INPUT --profile O2g2+s4 -o OUTPUT`.
No spoof components were disabled.

`full-table` and `array-prefix` have one source traversal equivalent in both
VM environment states. `environment-dependent` deliberately has no such
unconditional choice. The standard Rosetta round trip checks the first two
using `rosetta check --profiles O2g2+s4 --decompiler "mine=ADAPTER {}"`.

For an independent host-side check, link `vm-run.cpp` against the Rosetta
build's `libluauvm.a` and `libluaucommon.a`, using its Luau headers and
`-DLUAI_MAXCSTACK=1000000 -DLUA_VECTOR_SIZE=3`. Run it only on these
trusted fixtures and their trusted recompiles.

| Input | `safe` | `unsafe` | Replacement factory control |
| --- | --- | --- | --- |
| Full table | 14 | 14 | `unsafe-pairs`: 106 |
| Array prefix | 9 | 9 | `unsafe-ipairs`: 105 |
| Environment dependent | 6 | 10 | `unsafe-pairs`: 102 |
