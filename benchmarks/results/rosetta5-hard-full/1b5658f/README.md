# Exact-byte diagnostic replays: engine 1b5658f

These are not new complete Rosetta 5 Hard Full scores. Each replay uses the original archived bytes, identified by SHA-256, and the unchanged official comparator.

| Complete source run | Archived failing pairs | Recovered by 1b5658f | Still mismatching in these replays |
| --- | ---: | ---: | ---: |
| [46471841457, f4f9840](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457) | 198 | 107 | 91 |
| [46490205922, d48a685](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46490205922) | 171 | 79 | 92 |
| [46495550594, 4f11e01](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46495550594) | 151 | 59 | 92 |

Engine `1b5658f9541ed5d81047d0de1486a6d42f947241`. Rosetta `5806735e41e6ecfe236991bc06bffabb35459dd7`. Vitest 2391/2391, Luau VM 145/145, independent fixed-byte checks 64/64 and 144/144. There were no previously passing exact rows lost in any of the three archived cohorts. Cases overlap across archives, so do not sum their counts.
