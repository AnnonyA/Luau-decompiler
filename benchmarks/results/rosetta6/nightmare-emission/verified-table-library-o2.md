# Rosetta 6 Nightmare: Table library, optimized profile

- Case/profile: `table_library/O2g2+x7+o4`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747
- Frozen bytecode SHA-256: `8508c4c78c55e2761240c19b7c17e2ca4ac2782b19936fb0a920f3e56ce165de`
- Published baseline: `3c3adb6dd40c3fb42bd8350f51508f5a0c417d1a`
- Tested engine tree: `1957fb1aa21899b239831c199123c39271f82a5f`
- Before: no lines reproduced; after: all 30 expected lines and terminal state match.

The native backedge and first trip executed copies of the same ordered pretest. In the generated source the integer helper consequently ran only one iteration, corrupting the floating-point exponent consumed by the table program. The normalizer now shares the first trip with the existing backedge header only after verifying the ordered operands, both successors, and scratch lifetime. The comparison and the native poll stay in place. A test observes three iterations and zero-trip behavior; controls reject a different threshold, scratch observed on exit, or scratch read before assignment.

Both engines received the identical frozen input. The official Rosetta tier, profiles, scoring and limits were not changed. The separate Obfuscated tier was not run.

| Profile | Before | After |
| --- | ---: | ---: |
| `O2g2+x7+o4` | 10 / 11 | 11 / 11 |
| `O1g1+x6+o4` | 5 / 5 | 5 / 5 |
| `O0g1+x7+o1` | 8 / 8 | 8 / 8 |
| **Paired sample** | **23 / 24** | **24 / 24** |

All 23 previous passes were retained. Raw reports: [O2](table-library-paired-O2.json), [O1](table-library-paired-O1.json), [O0](table-library-paired-O0.json).

TypeScript build and whitespace checks passed. Focused native suite: **262 passed in 19 files**.

Full LUVEX suite: 4,217 passed, 29 skipped, 3 failed.
The same failing tests also fail on the published baseline; no new suite failures were observed:
- `phi-open-list-owner.test.ts`: finishes the original private list before trailing work (observed tail)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (different argument)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (interruptible adapter)

The [complete official score](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7450631176) is still 141 / 741. This focused result does not update that score.
