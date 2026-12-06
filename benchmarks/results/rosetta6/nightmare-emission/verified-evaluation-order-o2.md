# Rosetta 6 Nightmare: Evaluation order, optimized profile

- Case/profile: `evaluation_order/O2g2+x7+o4`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747
- Frozen bytecode SHA-256: `3b522b5479c29c623ed4c8f9c4ba0ccee8b7fbd3801def99c9c51dd6f85f3f6f`
- Published baseline: `c44ae13396d4dce860aaf8526cc289e6cead3dbe`
- Tested candidate engine tree: `2b23891f4f3899a91d009dbe4d66459c41558698`
- Before: 0 of 24 expected output lines. After: all 24 lines and the terminal state match.

The capture-fill loop had two copies of an effectful indexing packet at its first entry and native latch. The normalizer now recognizes an identical numeric comparison of the member read as a valid join, after proving that both routes agree on all live values. The bounded paired proof also covers the second copy of the loop exit and still rejects a different member or distinct exit. The added fixture observes the lookup order and preserves a real skipped store.

Both engines received a byte-for-byte checked copy of the same input, with the stock benchmark unchanged. The separate Obfuscated tier was not run. This is not a complete official benchmark result.

| Profile | Before | After |
| --- | ---: | ---: |
| `O2g2+x7+o4` | 9 / 10 | 10 / 10 |
| `O1g1+x6+o4` | 5 / 5 | 5 / 5 |
| `O0g1+x7+o1` | 8 / 8 | 8 / 8 |
| **Paired sample** | **22 / 23** | **23 / 23** |

All 22 prior passes were retained. TypeScript build and whitespace check passed; 258 focused native tests passed across 18 files. Raw reports: [O2](eval-order-paired-O2.json), [O1](eval-order-paired-O1.json), [O0](eval-order-paired-O0.json).

As a separate check, a local copy of official engine `4ec8968bbc4a314afce6ce0317eaf16740e724f0` with this numeric-entry file from the publication branch recovered `evaluation_order` and retained `captured_args`: [1/2 → 2/2](eval-order-official-overlay.json). No combined branch was published or measured in full.

`table_library/O2g2+x7+o4` recovers its capture-fill loop as well, but still fails in a different loop that affects numeric decoding. This is not counted as a new pass. The [latest official full result](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7450631176) remains 141 / 741.
