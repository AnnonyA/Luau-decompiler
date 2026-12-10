# Gauntlet: distinguish hard refusals from serial replays
Pinned Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`. Engines `b7f2c4f4e4939221ada22e227780e1776b082252` (official) and `c4871599a15120dab3bee28e2ae6b562df2ee194` (packed). Serial `rosetta fuzz` with one seed and one profile per run; nasty grammar for the nasty seeds, full grammar for seed20281. Input equality verified by cmp within each pair; the archived CI report does not provide these input hashes.

| Case/profile | Result on both engines | SHA-256 |
| --- | --- | --- |
| nasty23359/O0g2+x6+o2 | Refusal; 500,522 actual operations | `388b7a3d3b5d91e4eb2a62c61105381cfc373107f90cc06d978ec79f19b7663d` |
| nasty22362/O0g2+x6+o2 | Refusal; 507,711 actual operations | `08866d610e945c3ddc3411ef16014efff642bba8864665010ae9fe8b97ab0af0` |
| nasty25245/O0g2+x6+o2 | Refusal; 508,259 actual operations | `32557cab951cef8a5742d5f692293b3ec832f89b7c8a6c2a19e40ab84d5fab1b` |
| seed20281/O0g1+x7+o1 | Pass; 11.3 s / 10.4 s total | `b58c922c50f0fe778c4f70cc4f98aee50c3647dc2b339fabd89cde6ed780c262` |
| seed20281/O0g2+x6+o2 | Pass; 18.0 s / 13.5 s total | `314a5ff271c543dfd1379ad9fc98ee1370833ee9fd5ae5a7fe2601c07a838c30` |

Width audits count actual opcodes while skipping AUX words. Both archived seed20281 timeouts failed to reproduce locally even on the original engine. This is not evidence that an engine change fixed them or that concurrency caused them. No new full run, no engine edits or changes to existing limits.
