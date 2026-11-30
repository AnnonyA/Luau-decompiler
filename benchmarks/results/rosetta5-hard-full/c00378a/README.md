# Same-byte diagnostic replay (not an official full-tier result)

Engine: c00378a3d46bcad752ddf14bfa9d7e67b13864e2. Rosetta: 5806735e41e6ecfe236991bc06bffabb35459dd7, suite hash 392df08259c2d2e7.

All 198 rows originally failed in the official Hard Full run of f4f98400d441d8874720229ccdfa34ebf5d9a529 (12,264/12,462; GitHub Actions run 46471841457). Each row uses that run's original transformed bytecode identified by its SHA-256 and the unchanged official Rosetta comparator. The per-case matrix now has 32 passing and 166 mismatching rows. This selected failure replay is neither the full tier nor a new official score. The previous independent diagnostic cohorts remained 64/64 and 144/144; the pinned engine passed 2,351 project tests and 117 native differential tests.

[Official JSON and gallery](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457/artifacts/15410215664) · [Exact bytecode input archive](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457/artifacts/15409980656)
