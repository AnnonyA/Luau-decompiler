# Rosetta 6 Nightmare Gauntlet: two reader recoveries
These are two stock local replays, not a full or official run.

Runner Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, profile `O0g2+x6+o2`, serial `rosetta fuzz --grammar nasty --seeds N..N+1`, adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`. Unmodified stock inputs were captured and compared with cmp before interpreting results; the archived CI report did not provide those input hashes.

| Profile | Before b7f2c4f | After c487159 | Input SHA-256 | Real ops / words |
| --- | --- | --- | --- | --- |
| nasty25114 | [Refused](nasty25114/official/verdict.json) | [1/1](nasty25114/packed/verdict.json) | `2b2658d9b1492c8e2247d73565fda1b24552b951b8046c97006b13e7bd8da368` | 392,053 / 575,909 |
| nasty23851 | [Refused](nasty23851/official/verdict.json) | [1/1](nasty23851/packed/verdict.json) | `fa6f6065be4a5e1eb0642737ee32834cc542a70a6fb4093de460491793552bd3` | 438,060 / 647,218 |

Exact engines: `b7f2c4f4e4939221ada22e227780e1776b082252` and `c4871599a15120dab3bee28e2ae6b562df2ee194`. Both were already published; there are no code edits here. Both inputs fit the existing int32+spill storage path and are below the existing real-operation cap. See the width and pool JSONs in each case. Neither case needed the newest int24 lane. The local runner wall times after were 32.7 s and 35.8 s; decompiler CPU was 23.216 s and 25.278 s (not total). No new overall score.
