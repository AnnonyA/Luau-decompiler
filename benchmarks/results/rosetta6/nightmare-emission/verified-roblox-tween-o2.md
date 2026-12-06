# Rosetta 6 Nightmare: Roblox Tween, optimized profile

This is a case-level result, not a new official Nightmare score. The official suite, profiles, resource limits, adapter and score are unchanged. The separate Obfuscated tier was not run.

- Case/profile: `roblox_tween/O2g2+x7+o4`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747
- Frozen input SHA-256: `954dba6a7b20b93d31fa067cc5856d536a6662e56828670a5746563f4890d5ef`
- Base: `8cb0b920b48a6f02a27799187c1a777167fecec3`
- Tested candidate engine tree: `52836a6efe9e01e3e1d94109a1da16e08f77e026`
- Before: mismatch (printed 0 lines, wanted 9). After: pass, including all 9 lines and the terminal game state.

The adapter checked both SHA-256 and a byte-for-byte comparison with the frozen file before delegating to the unmodified Rosetta runner.

Three separable changes account for the case: preserve the keyed `n` field of a fresh open argument pack; prove both entries of the copied numeric capture-fill loop against the same table read; and share an exact record refresh with one field read, without reordering the state write, record load, member load or VM poll. Synthetic controls keep nil holes and false, reject changed keys and live scratch, and observe the order of state writes and effectful index reads.

## Validation

| Same-bytecode profile | Base | Candidate |
| --- | ---: | ---: |
| `O2g2+x7+o4` | 8 / 9 | 9 / 9 |
| `O1g1+x6+o4` | 5 / 5 | 5 / 5 |
| `O0g1+x7+o1` | 8 / 8 | 8 / 8 |
| **Paired sample** | **21 / 22** | **22 / 22** |

All 21 previous passes were retained. Raw Rosetta reports: [O2](tween-paired-O2.json), [O1](tween-paired-O1.json), [O0](tween-paired-O0.json).

TypeScript build and Git whitespace check passed. Native focused suite: 255 tests passed across 18 files. Full LUVEX suite: 4,210 passed, 29 skipped, 3 failed. I reproduced the same three named failures on the published base: two structural checks in `shared-call-entry.test.ts` (different argument and interruptible adapter) and the observed-tail structural check in `phi-open-list-owner.test.ts`. This candidate does not resolve those failures. The other lane is validating a restriction for the first two.

The latest [official combined report](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7440483518) remains 19 / 739. A new full run on the integration branch is required to update that number.
