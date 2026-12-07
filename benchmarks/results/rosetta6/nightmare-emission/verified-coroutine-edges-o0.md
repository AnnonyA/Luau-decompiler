# Rosetta 6 Nightmare: Coroutine Edges O0 behavior

Focused stock check of the official Nightmare profile `O0g1+x7+o1`. This is not a new full Nightmare run. The stock runner, adapter, generated input, profile, limits and scoring were unchanged.

`coroutine_edges/O0g1+x7+o1`: baseline prints 0 of 35 expected lines. The candidate passes in both stock runs, matching the output and terminal state. Bytecode SHA-256: `ac5200eb6b8d364a55e48a44c575714daf22d4076d84ec10ba66854ce24d1def`. The wrapper checks the input hash and compares it byte-for-byte with the frozen file before invoking the stock adapter.

The VM's two alternative fixed fills write positions 1–16 of the same table. An open fill joins those branches and continues at position 17. The old output emitted the continuation as a second table so its earlier positions were nil. The ownership proof now works independent of prefix length while continuing to require the same dominating allocation, untouched suffix, matching array capacity, and no aliases or live captures. Constructors already emitted with a contiguous prefix still take their old path. The branch regression exercises both choices, observes one callback invocation per call, and observes zero results as well as three results with a nil hole.

The previous `nasty1997/O0g1+x7+o1` pass is a paired positive control on frozen SHA-256 `4993faf2b95d12588b15893a5a2c6783a7f5e59ba67d68f1c5f3eae822988ef1`. All 25 previously passing controls retained their passes (including nasty1997). Including the target once, the paired set is 25/26 → 26/26.

Baseline engine `294e3a55b75433f251fda6f84b2430543bedcb7f`; Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747. [Exact target, retry and controls in the stock JSON](verified-coroutine-edges-o0-paired.json).

Verified candidate engine `59b5b81185dfaef5253178ec2cbd3616046aa15a`, tree `743d810b1792eb9cb6a78864d93301e6b11a02fb`. Native-focused suite: 277 passed. Default project suite: 4,606 passed, 38 skipped, 0 failed (558 test files). TypeScript build succeeded.
