# Rosetta 6 Nightmare: Nested Inlining O2 behavior

Focused stock check of official Nightmare profile `O2g1+x7+o3`. This is not a full Nightmare run. Runner, adapter, cases, profile, limits, and scoring were unchanged.

`nested_inlining/O2g1+x7+o3` printed `50\t1` rather than `50\t101` at line 7. The candidate passed both attempts, with all eight lines and the same terminal state. Bytecode SHA-256: `2aaca1b3ab30304c45d0f4a42a90a2b1afa43ff709274864008ade5a58f12c4d`. The wrapper compared the input byte-for-byte with the frozen file before invoking the unchanged adapter.

An entry arm copied the same captured arithmetic update as the repeat header and then jumped to the repeat's shared test. The header no longer dominated the cycle, and reconstruction lost the repeat on the rare value that needed another visit. The patch shares only the identical update suffix, preserving each arm's setup, the existing backedge, and the distinction between genuinely different updates. The native regressions exercise both arms, the rare repeat, the normal single visit, and a differing update that must remain separate.

All 27 previously passing controls retain their passes, including Iterators, Coroutine Edges and nasty1997. Including the target once: 27/28 → 28/28. Nested Inlining O0 is not covered by this result.

Baseline engine `ad00aca3107ae720969440eec56271baa6aee429`; Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747. [Paired target, rerun, and controls](verified-nested-inlining-o2-paired.json).

Verified candidate engine `5d231de072c42af22e338cf832eadac30b780bd0`, tree `3edb2cdc6e7d98c3493d78b755fb908ee4d86ea5`. Native-focused suite: 281 passed. Default project suite: 4,610 passed, 38 skipped, 0 failed (560 test files). TypeScript build succeeded.
