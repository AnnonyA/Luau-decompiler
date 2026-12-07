# Nightmare Libraries: first focused replay

Priority: get all eligible Libraries rows passing, before moving to Gauntlet.
The last official Libraries result is 13/57 (22.81%). The official report has
15 mismatches, 23 decompilation failures, six refusals, and 39 unusable original
rows outside the denominator. This sample does not update the official result.

- Engine: `5a0d94910ce6c125a2a1685a10218304a75c07ac`
  (tree `d854d37b5d25c9353d7bdccbd1d5f0afdde6a2ca`).
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
- Only the `libraries/<name>` paths below, using the stock module + spec
  mechanism. No cases, scoring, profile, timeout, or runner changes. The
  separate Obfuscated tier was not run.

| Library/profile | Last official | Current focused replay |
|---|---|---|
| Signal / O0g1+x7+o1 | mismatch | pass, repeated, 12 spec lines |
| Option / O2g1+x7+o3 | mismatch | pass, repeated, 46 spec lines |
| Option / O0g1+x7+o1 | mismatch | 0/46; emitted module returns no result |
| TableUtil / O0g1+x7+o1 | mismatch | 0/40; nil receiver of GetService |
| Inspect / O0g1+x7+o1 | mismatch | 0/48; nil call |
| JSON / O0g1+x7+o1 | mismatch | 0/14; emitted module returns no result |
| Middleclass / O2g1+x7+o3 | mismatch | 0/118; numeric index of nil |
| Signal / O2g1+x7+o3 | mismatch | 0/12; still mismatch |

The two repeated passes use exact frozen bytecode:
- Signal: `ef4ba88f88312b35fea1a047dad3c9ca3ce79a6f6740aa4e70740387f9b6c891`.
- Option: `6b525199cb97e2d68d960f307267a43eb642a30be0bb53ef44a4af430dd05834`.

The repeated adapter checked SHA-256 and byte equality by `cmp` before
passing the input to the unchanged `adapters/annonya.sh`.

[Stock JSON and all frozen hashes](libraries-priority-baseline-checks.json).
