# Rosetta 6 Nightmare Libraries: clean linear candidate
Focused checks with stock Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`, serial and exact `O0g2+x6+o2` bytecodes.

| Case | Frozen input SHA-256 | Outcome | Full focused wall time |
|---|---|---|---:|
| t | `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72` | [1/1](t.json) | 32.539 s |
| Bump | `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607` | [Emits, recompile fails: 200 locals](bump.json) | 34.606 s |
| Lume | `bc4b7b282565594a5b781c3cda3e2084cbac422236fe17fa4101140ae7571a87` | [Emits, recompile fails: 264/255 registers](lume.json) | 34.469 s |

The only engine change relative to `b88a971` is removal of the older return-finalization walk. Preserves the arithmetic reduction and restores the presentation check for inline arguments. These are focused results, not a complete tier score.
