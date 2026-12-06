# Rosetta 6 Nightmare: Strings O2

- Case: `strings/O2g2+x7+o4` (one official profile; not a run of the separate Obfuscated tier).
- Frozen bytecode SHA-256: `fa946a726c75bc7988cb3848a7dc524255922ace59515f2f73ffa15b8de7c52d`.
- Base engine: `4ec8968bbc4a314afce6ce0317eaf16740e724f0`.
- Candidate engine: `44780deee83873c1347eefecfd2cc190f3a00c44`, tree `9cb6a1a6accab481c36346350cee10b7f62aae87`.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, unchanged stock adapter and limits.
- Focal behavior: **7/8 → 8/8 output lines** and matching terminal outcome after the change. Stock reports **mismatch → pass** twice: [isolated](strings-o2-focal.json) and [paired](strings-o2-paired-O2g2+x7+o4.json).
- Expected final line (tab-delimited): `x1-12-23-3  3  9  0  1  2`. Previous engine emitted `x  3  9  0  1  2`.
- Paired behavior: **23/24 → 24/24** (same 24 case/profile pairs). All prior passing keys remained passing. Recorded reports: [O2g1](strings-o2-paired-O2g1+x7+o3.json), [O1g1](strings-o2-paired-O1g1+x6+o4.json), [O0g1](strings-o2-paired-O0g1+x7+o1.json).
- Tests: 255 native tests passed (19 files); project suite: 4,595 passed, 38 skipped, 0 failed; build and whitespace checks passed.

## Cause and check

The numeric prep's first trip had a truth-test split between physically identical copies of the same indexed read, FASTCALL and ordinary fallback, type comparison, and remainder. On the first trip the shape did not match the actual numeric latch; the old result lost the loop's concatenation and store. The normalizer now routes only the first-trip gate to the proved equivalent native latch entry. It does not alter the native zero-trip or exhaustion edges, the body, or any operand. The tests cover lookup side effects and ordered concatenation for both gate values, separate zero-trip and exhaustion returns, and reject a different key, fallback, comparison, remainder, or edge.

To reproduce, build both engines, then use the unchanged `rosetta check --profiles O2g2+x7+o4` and `adapters/annonya.sh` for `cases/strings.luau`. The paired wrappers verify SHA-256 and byte-compare the input against the frozen file before invoking the normal adapter. The engine is never given the original source.

The complete official Nightmare result remains [141/741 (19.03%)](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47595638309). These are focused checks, not a new full run.
