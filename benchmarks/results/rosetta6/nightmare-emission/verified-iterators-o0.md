# Rosetta 6 Nightmare: Iterators O0 behavior

Focused stock check of the official Nightmare profile `O0g1+x7+o1`. This is not a new full Nightmare run; the stock runner, adapter, generated input, profile, limits, and scoring were unchanged.

`iterators/O0g1+x7+o1`: baseline prints 9 of 30 expected lines, then calls the ipairs iterator with a nil state and index. The candidate passes both stock attempts, matching all output and the terminal state. Bytecode SHA-256: `51b312720b93ed4d435c46bf43d30a3560d0e7d164084d71534fa6c1dd76845b`. The wrapper checks the input hash and compares it byte-for-byte with the frozen file before invoking the unchanged adapter.

Both control-flow edges execute identical open call chains after separately setting up their inputs. The shared successor consumes an open pack with SETLIST. Treating the two results as scalar phi values lost the iterator's second and third returns. The patch shares only the two identical calls, leaving per-edge setup and each call's order untouched. It requires the same one-way exit and rejects entry into the middle of the pack and protected VM protocol ranges. Native regressions check both branches, distinct values and effects, a result pack with a nil hole, and a fixed-result control that must remain scalar.

The 26 passing controls retained their passes (including Coroutine Edges and Nasty1997). Including the target once, the paired set is 26/27 → 27/27. This does not establish a pass for Iterators O0g2, which is separate.

Baseline engine `59b5b81185dfaef5253178ec2cbd3616046aa15a`; Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747. [Target, retry, and paired controls](verified-iterators-o0-paired.json).

Verified candidate engine `ad00aca3107ae720969440eec56271baa6aee429`, tree `a53d658374256648f61814472623d84097e5ced6`. Native-focused suite: 279 passed. Default project suite: 4,608 passed, 38 skipped, 0 failed (559 test files). TypeScript build succeeded.
