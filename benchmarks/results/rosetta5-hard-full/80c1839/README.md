# Exact-byte diagnostic replays: engine 80c1839

These are **not new complete tier scores**. Each row reuses the SHA-256-matched bytecode from an existing Rosetta 5 Hard Full run, with the unmodified official semantic comparison and profiles.

| Complete source run | Exact failure rows | Recovered by engine 80c1839 | Still mismatching in these replays |
| --- | ---: | ---: | ---: |
| [46471841457, f4f9840](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457) | 198 | 78 | 120 |
| [46490205922, d48a685](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46490205922) | 171 | 50 | 121 |

The engine is `80c18392e5ff939b3ea0249f708d8947cf7cbe78`; official Rosetta revision is `5806735e41e6ecfe236991bc06bffabb35459dd7`. There are no lost passes in either archived cohort since the preceding engine candidates. Two independent sets were retained; do not sum their counts because some program/profile pairs overlap.
