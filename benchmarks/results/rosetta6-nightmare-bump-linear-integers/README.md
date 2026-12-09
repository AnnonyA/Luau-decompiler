# Rosetta 6 Nightmare Libraries: Bump reader handoff
Focused result only, not a complete Nightmare score.
- Profile: `bump/O0g2+x6+o2`.
- Frozen stock bytecode SHA-256: `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607`; byte-for-byte checked.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, exact stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`, serial.
- Before: [decoder rejection in the complete official report](https://github.com/AnnonyA/Luau-decompiler/actions/runs/48222859033/artifacts/16252445292); intermediate candidate [still timed out](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7558331920).
- After: [stock verdict](verdict.json), first stock emission, fails recompilation at line 1346 (200 local registers, `luvexValue198`). Wall time for the stock check: 35.862 s, including preparation and compilation. No behavior pass claimed.
- Diagnostic CLI with these same frozen bytes: 45.241 s → 16.617 s, 8,685,876 → 1,628,493 bytes including the header. One measured pair, not stock timings.
- TypeScript build and 75 targeted tests passed, including closed nonnegative remainder, preservation of negative zero, open arity, and unknown metamethod boundary.
