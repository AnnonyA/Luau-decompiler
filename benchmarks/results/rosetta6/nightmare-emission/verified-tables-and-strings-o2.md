# Rosetta 6 Nightmare: Tables and strings, optimized profile

- Case/profile: `tables_and_strings/O2g2+x7+o4`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747
- Frozen bytecode SHA-256: `874f41231eb9115924981d5baaa7e790451d38946201a90d8aaed6ac47858d37`
- Published baseline: `43041c5fc2ec8401de329f504696a3edae5e0c8a`
- Tested engine tree: `92f574a5b2708b480b4d49587188ed435d90c64a`
- Before: 0 of 2 lines reproduced. After: both expected lines and terminal state match.

Two independent checks were missing in native loops. The normalizer now shares a state refresh followed by an identical MOVE after matching state stores; a different MOVE or state write remains separate. For the numeric first entry, the native loop has already validated its current index even when its step sign is not available to the reconstructor. Within the existing bounded proof, scalar nil/move facts let the reconstructor exclude an unreachable scratch read, and the copied type-check frontier can preserve the capture fill and concatenation without guessing the sign. Controls cover a genuinely live scratch value, a different type check, and distinguishable state writes.

Both engines received the identical frozen input. The official Rosetta tier, profiles, scoring and limits were not changed. The separate Obfuscated tier was not run.

| Profile | Before | After |
| --- | ---: | ---: |
| `O2g2+x7+o4` | 11 / 12 | 12 / 12 |
| `O1g1+x6+o4` | 5 / 5 | 5 / 5 |
| `O0g1+x7+o1` | 8 / 8 | 8 / 8 |
| **Paired sample** | **24 / 25** | **25 / 25** |

All 24 previous passes were retained. Raw reports: [O2](tables-and-strings-paired-O2.json), [O1](tables-and-strings-paired-O1.json), [O0](tables-and-strings-paired-O0.json).

TypeScript build and whitespace checks passed. Focused native suite: **269 passed in 19 files**.

Full LUVEX suite (default runner): 4,224 passed, 29 skipped, 3 failed.
The same failures also occur on the published baseline; no new failures were observed:
- `phi-open-list-owner.test.ts`: finishes the original private list before trailing work (observed tail)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (different argument)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (interruptible adapter)

The [complete official score](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7450631176) is still 141 / 741. This focused result does not update that score.
