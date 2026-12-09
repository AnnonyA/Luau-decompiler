# Rosetta 6 Nightmare Gauntlet: seed21830
This is a single local stock replay, not a full or new official score.

- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, typed-v3, `rosetta fuzz --grammar full --seeds 21830..21831 --profiles O0g2+x6+o2`, serial.
- The stock adapter was used unmodified (SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`). The wrapper only copied its input.
- All three captured inputs (4,479,066 bytes) were compared with `cmp`, SHA-256 `0b0a5db7e0d4fbc3a2e4aa27f506d8456d153ea0bf7bff4493d7b0f4215706d3`. The archived official report does not include the original input hash for this row; byte-for-byte equality refers to the three local executions.
- [Official engine](official/verdict.json) `b7f2c4f4e4939221ada22e227780e1776b082252`: reader refusal at the constant count, 11.6 s total.
- [Integrated engine](integrated/verdict.json) `5d5b600ce39c91fb5ae8d7e303b92d7f54900a70`: 1/1 behavior, 23.6 s total. The fix predates the latest numeric lanes.
- [Packed engine](packed/verdict.json) `c4871599a15120dab3bee28e2ae6b562df2ee194`: 1/1 behavior, 24.5 s total.
- Source and compilation profile unchanged; no patches to the engine or runner in this branch. No new full run. The last official result remains 306/739 (41.41%).
