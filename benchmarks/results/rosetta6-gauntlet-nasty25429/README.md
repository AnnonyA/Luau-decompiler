# Rosetta 6 Nightmare Gauntlet: nasty25429
One local stock replay, not an official or full-tier score.

- Same Rosetta revision `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, `rosetta fuzz --grammar nasty --seeds 25429..25430 --profiles O0g2+x6+o2`, serial.
- Unmodified stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`; the wrapper only copies its input.
- Inputs: 6,464,529 bytes, equality verified with cmp, SHA-256 `b3b7236215cbd75f89c9ac25ce13692ee69af9cdc572d895356fc9a98fbde23d`. CI did not archive the input hash; equality refers to the two local runs.
- [Official engine](official/verdict.json) `b7f2c4f4e4939221ada22e227780e1776b082252`: reader refusal, 15.3 s total. [Packed engine](packed/verdict.json) `c4871599a15120dab3bee28e2ae6b562df2ee194`: 1/1 behavior, 30.9 s total; 22.736 s measured decompiler CPU, not total wall time.
- [Framing audit](width-audit.json): prototype 15 has 522,444 words but only 357,603 operations and 164,841 AUX words. It does not exceed the real-op ceiling. [Pool audit](pool-audit.json): 156,731 numeric constants, of which the existing int32+spill choice needs 716,300 retained bytes; the 16/24-bit fallback is not needed by this pool. The audits are read-only inventories, not alternative parsers or eligibility rules.
- No engine edits, no runner or limits changes, no new full tier. Last official full Nightmare remains 306/739.
