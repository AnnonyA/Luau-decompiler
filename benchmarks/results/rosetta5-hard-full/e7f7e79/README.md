# Exact-byte diagnostic replays: engine e7f7e79

The files below replay each unfinished program/profile from three complete Hard Full runs. Each row uses the original captured bytes identified by SHA-256, with the unmodified Rosetta semantic comparator. These results do not replace the complete scores.

| Complete source run | Archived failing pairs | Recovered by e7f7e79 | Still mismatching in these replays |
| --- | ---: | ---: | ---: |
| [46471841457, f4f9840](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457) | 198 | 91 | 107 |
| [46490205922, d48a685](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46490205922) | 171 | 63 | 108 |
| [46495550594, 4f11e01](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46495550594) | 151 | 43 | 108 |

Engine `e7f7e796838f074eac6e8b2af4e9b22aaf0ee75c`; Rosetta `5806735e41e6ecfe236991bc06bffabb35459dd7`. Vitest 2380/2380, Luau VM 145/145, independent fixed-byte checks 64/64 and 144/144. The earlier f4 and d48 replays use the same row set and show no lost passes. Do not sum the counts across runs; some program/profile pairs overlap.
