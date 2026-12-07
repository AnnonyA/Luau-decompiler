# Rosetta 6 Nightmare: Control Flow, external dispatch entries

Focused behavior verification. No change to benchmark, cases, profile, limits,
or scoring. No run of the separate Obfuscated tier. This is not a new official
Nightmare score.

- Base engine: `20ceb68fc688cd49e2cbc89a0f347d4bc194bd13`.
- Private open vararg record fix: `5baf4db4f040c0e126be9151e6dce9e7c4bc516c`.
- External dispatcher entry fix: `f9736ee54338b95d787695991ee017c7ba692b93`; verified engine tree
  `0252cbde9df989a617ed4cf24b5f4e089a5f47ec`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747.
- Exact profile: `O2g2+x7+o4`.
- Input bytecode SHA-256: `7b74ccf784ea82b043533e197eed0f3270217c4a79d269c073a8ded533bfc51d`.

`control_flow` progressed from **0/6 printed lines to a stock pass twice**,
with the same six lines and returned state. The first commit preserves the
record's `n` field without changing the arguments or dispatch of either
fastcall fallback. It does not alone make the case pass. The second copies
linear external entry paths to the same dispatch body, without reusing an
incompatible lookup result or cloning an interrupt poll.

The exact target pass and Debug Names control total **1/2 to 2/2**. All 28
additional paired controls retained their passes (the 24 profiles exercised
before this fix, and Nested Inlining, Coroutine Edges, Iterators, and
nasty1997). The focused native tests exercise separate argument branches,
fixed-length list semantics, lookup effect order and frequency, and reject an
entry prefix with an interrupt poll.

The project build passed. Default suite: 4684 passed, 38 skipped and 0 failures in 573 files. Focused native suite: 315 passed.

[Stock JSON summaries](verified-control-flow-o2-checks.json).
Re-run with stock `rosetta check --profiles O2g2+x7+o4` and
`cases/control_flow.luau` against both LUVEX builds. The wrapper used only
`sha256sum` and `cmp` on the bytecode before invoking the unchanged stock
LUVEX adapter. The original is used only by Rosetta as a reference output.
