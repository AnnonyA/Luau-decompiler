# Gauntlet: three O0g1 serial timeout replays
Stock Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, `rosetta fuzz --grammar nasty --seeds N..N+1 --profiles O0g1+x7+o1`, serial. Adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`; the wrapper only captured the actual invocation input. Official engine `b7f2c4f4e4939221ada22e227780e1776b082252`, integration `c4871599a15120dab3bee28e2ae6b562df2ee194`.

| Case | Both results | Total wall, base / integration | Input SHA-256 |
| --- | --- | --- | --- |
| nasty25320 | Pass | 12.8 s / 12.1 s | `4df6594682b3d1e31ec7b57600e19bbeb759d8c78b75a641de3bbe5339cfb85f` |
| nasty25398 | Pass | 24.4 s / 24.7 s | `6b678ea6d0dbfdaa4457e5a09c11535f5c2ba4b0d90cde0f658ad1982ab6b800` |
| nasty25628 | Pass | 10.9 s / 10.8 s | `5a94003cff1bce06d77e8c9f8c2f7e8782e86d6a680e03292284a6c5dd0a0a21` |

Cmp succeeded for each local pair; CI did not keep the bytecode hash. All three had timed out in the archived official run; this does not prove what caused that difference. No engine patch, no new official result.

Separately, one Node CPU profile on the frozen nasty25398 input of the integration [gave this sampling distribution](nasty25398/profile/summary.json) (23,928 samples over 21.69 s). Bindings alone accounted for 5.79 s of self samples, including identifier lookup at 1.40 s; constant analysis had 1.83 s self. This identifies candidates for measurement, not proven savings or a scoring run. Self and inclusive costs overlap, so do not sum them.
