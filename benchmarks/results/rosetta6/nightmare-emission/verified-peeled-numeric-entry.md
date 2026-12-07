# Rosetta 6 Nightmare: equivalent peeled numeric entries

This is a focused behavior check, not an official Nightmare score. Rosetta,
its profiles, tests, scoring, limits, and stock adapter were not changed.
The separately scored Obfuscated tier was not run.

- Base: `f9736ee54338b95d787695991ee017c7ba692b93` (Control Flow fix on the last official engine).
- Candidate: `dd1139dfb714ae4be60d661ad0b617b37f782ace`, verified tree
  `0c45c29b6641b3e7fc0bf0949f7bfbf0ceaf914d`.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
- Profile: `O0g2+x6+o2`. Before/after used byte-for-byte identical inputs.

| Case | SHA-256 | Before → after |
|---|---|---|
| Loop Exits | `70099e92a65e3f880f9ba5853b4455062288a3f4d9be7e14e700a9b10d6c6c96` | 0/8 lines → 8/8, same return state; passed twice in stock |
| Upvalue Identity | `63c55f045a6b73d522e64534cf96c05f0505d40ac6725d7bf8f265975d5b22e2` | 0/50 lines → 0/50; still a mismatch |
| Value Chains | `2b00404d4d74f8ee4f22d73145a7d5979d05d27fe5d3b7bbd9180f4ae245af0a` | 0/26 lines → 0/26; still a mismatch |

In Loop Exits prototype 13, the first numeric iteration enters a pure
selector (original PC 695) after the native prep (655). The repeat step (657)
only enters one copy of the lookup and comparison (PC 440). With the two physical
entries, reconstruction omits that first-trip loop region and the exit
copy of the callee. The eventual nil call is downstream of that omission.

The new pass compares raw instructions with the same register operands and
auxiliary fields, follows both branches, and accepts only identical meeting
PCs. The initial selector becomes an ordinary jump into the equivalent
latch entry. Reads and comparisons (which can call metamethods) still
execute once at the same point on each path. Polls, different comparisons
or indices, and unknown instructions stop the proof. The native regression
exercises lookup/call effects, nil in a three-value return, and zero trips.

All 26 paired stock controls passed on both builds, including Control Flow and Debug Names. TypeScript build succeeded. 122 focused tests passed with the native Luau runner configured (9 files); the bytecode proof regression was also rerun separately.

## Reproducing the triage

- Use the stock `rosetta check --profiles O0g2+x6+o2` on the three case files
  against both built checkouts. Check the SHA-256 of each supplied input
  against the table before invoking the unchanged adapter. The benchmark
  uses original source only as its reference.
- [Stage snapshots](trace-stages.mjs) (Node 24):
  `node trace-stages.mjs <built checkout> <frozen.luauc> <output dir>`.
  The tool saves source snapshots at six stages and a SHA-256 manifest.
  Snapshots do not participate in scoring. On these three giant cases
  early snapshots exceed the VM's local-register cap; the `pre-recovery`
  snapshots already reproduce all three stock error classes. For Loop Exits,
  the missing region is visible in the raw reconstruction itself.
- [Numeric selector census](numeric-entry-census.mjs):
  `node numeric-entry-census.mjs <built candidate> <frozen.luauc>...`.
  It reports the original selector and latch-entry PCs per changed prototype
  without running the programs. Among the 12 archived bytecodes audited,
  only Loop Exits matched this proof. The other two nil failures are not
  solved by this rewrite; their lowest observed loads were slot lookups in a
  table, rather than an unassigned merge binding. Next: find the missing
  producer of those slots before grouping them as a common bug.

[Stock check summaries](verified-peeled-numeric-entry-checks.json).
