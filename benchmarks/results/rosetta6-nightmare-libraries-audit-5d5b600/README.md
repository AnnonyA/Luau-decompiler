# Nightmare Libraries: complete local serial audit

This is **Libraries only**, not a new official Nightmare run. Engine `5d5b600ce39c91fb5ae8d7e303b92d7f54900a70`, tree `a3ff78a3496d8c3610a63d7a4e0d4d393b11d7ec`, no engine code changes. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`.

- All 96 case/profile identities (16 × 6) from the [official run](https://github.com/AnnonyA/Luau-decompiler/actions/runs/48222859033) match by case and profile labels. Stock `rosetta check libraries/<case> --profiles <profile>`, serial (`RAYON_NUM_THREADS=1`), one JSON per identity. Six same-engine receipts were reused exactly once; the other 90 were executed for this audit. No limits changed.
- Local: **56/58 (96.55%)** eligible; 38 unusable originals, 2 reader refusals, 0 other failures. Fun and Promise `O0g2+x6+o2` matched the previously frozen bytes.
- Official eligibility intersection: **55/57 (96.49%)** locally, with +28 common eligible gains and 0 losses versus the official 27/57 Libraries rows. This compares identities and available hashes; it does not establish byte-for-byte comparisons for every row against the official artifact.
- The only eligibility difference was `md5/O0g2+x6+o2`, unusable in the official run but eligible and passing locally. It is counted only in 56/58, not 55/57. The separate official Nightmare score remains 306/739.

[Identity summary](cohort-summary.json) SHA-256 `084f620681b617391ff133fba869a040255b14c1faef06376b6622152d6b907e`. [Ledger with original stock JSON for each row](stock-rows.json) SHA-256 `b371b341e191c8926053a95ae015d4a6b1e62b5f7669f97064c9b2d1737dae8b`.
