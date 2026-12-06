# Rosetta 6 Nightmare: nasty1997 O0 behavior

Focused on the official Nightmare profile `O0g1+x7+o1`. Stock runner, adapter, cases, limits, and scoring were unmodified. This is not a new full Nightmare run.

| Measurement | Baseline | Candidate |
| --- | ---: | ---: |
| `nasty1997/O0g1+x7+o1` | mismatch, 0/68 lines | pass, output and terminal state identical |
| Unchanged stock controls (four Nightmare profiles) | 24/24 | 24/24 |
| Target and controls, counting each row once | 24/25 | 25/25 |

- Case bytecode SHA-256: `4993faf2b95d12588b15893a5a2c6783a7f5e59ba67d68f1c5f3eae822988ef1`. The adapter wrapper checks both the SHA-256 and byte-for-byte equality before invoking the unchanged adapter. It also checked frozen bytes on all controls.
- Baseline: `b54c209e007157406fa403b1f558216df2ded026`. Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`. Luau: 0.747.
- The CFG commit shares the effect-equivalent guarded lookup at numeric loop entry and latch without altering the result pack or observable scratch values. That step alone still mismatches.
- The SETLIST commit retains the fixed chunks and preserves the final open call in positional list context. It coalesces only one proven private allocation, with the original array capacity, no observable identity, and no previous writes overlapping the suffix. The tests cover an ordinary constructor, sparse holes, zero and multiple results, callback effects, and ownership rejection.

[Stock reports: target, rerun, and controls](verified-nasty1997-o0-paired.json).

- Verified engine commits: `bd562dba405f1b75d5deefcdccd482e3c0ef7910` (CFG) and `294e3a55b75433f251fda6f84b2430543bedcb7f` (SETLIST), engine tree `a00058136e9c065d9eb580a76ea873bbff71bfec`.
- On the final engine, the case passed both fresh stock attempts. Native-focused suite: 270 passed. Default test suite: 4,605 passed, 38 skipped, 0 failures (558 test files). TypeScript build succeeds.
