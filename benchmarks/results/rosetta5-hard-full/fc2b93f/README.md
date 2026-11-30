# Same-byte diagnostic replay (not a complete official score)

Engine fc2b93f671736dd24cbb994cb1b41bbd665969f5. Rosetta 5806735e41e6ecfe236991bc06bffabb35459dd7, suite 392df08259c2d2e7.

This replays the 198 failing test/profile rows from the official f4f9840 report (GitHub Actions 46471841457, 12,264/12,462), not the entire tier. The SHA-256 in each row identifies its original transformed input. All 198 were replayed. The candidate repairs 59 of them; 139 still mismatch. Compared with 4f11e01's 48 passes on these exact inputs it gains 11, with no previously passing row lost. The pinned candidate also passes 2,362 project tests, 139 native boundary tests, and independent 64/64 and 144/144 exact replay groups.

[Original report and gallery](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457/artifacts/15410215664) · [Original bytecode archive](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46471841457/artifacts/15409980656)
