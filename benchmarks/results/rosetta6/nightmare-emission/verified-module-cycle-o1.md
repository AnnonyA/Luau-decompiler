# Rosetta 6 Nightmare: module graph initialization and dispatcher continuation

- Baseline LUVEX: `3f3f0afcb5a4ef54178ed5e3ab15d61ab1ead6e3`. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, suite fingerprint `32d8b442d145c0c7`.
- Case: `module_cycle/O1g1+x6+o4`. Both builds saw the same exact bytes for the main and every module; see [SHA-256 inventory](module-cycle-o1-inputs.sha256). Module `a`, the first divergent module: `e2ebe5671e7160b840f695537bf568ad5accf07b338678d165fab7bf77efe36e`. The engine still receives only the original bytecode.
- Before: the recompiled graph attempted to index nil with `d` in `prog.a`. After: the official runner matched the original's observation, `Module code did not return exactly one value (a)`. The deliberate module error is a benchmark pass when it matches the original. No fixture or runner was changed.

| Paired profile | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O1g1+x6+o4](module-cycle-o1-paired.json) | module_cycle, captured_args, dead_code, strings | 3/4 | 4/4 |
| [O2g2+x7+o4](module-cycle-o2-paired.json) | events, closures, dead_code, numbers | 4/4 | 4/4 |
| [O0g1+x7+o1](module-cycle-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Focal sample** | | **15/16** | **16/16** |

The normalizer can now share a copied nullary reader when the result comparisons and successor frames agree, without simulating instructions inside a protected packet. The native step's truth fact follows its initial value, not the register after a write. An exact duplicate method setup can reuse the existing store suffix and matching exit, with its receiver and fixed arity preserved. A dispatcher whose refresh is just one register-indexed record load can share that load without moving the state write or losing the native backedge poll.

Reference consulted: [Luau 0.747 VM](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp#L2519) for native numeric-step and interrupt behavior; [Tovek at ce2ea332](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/src/lifter.rs#L1572) for pairing native initialization and step while retaining distinct continuations. The proofs here are independent TypeScript, not adapted source.

Validation: TypeScript build, whitespace check, and 228 tests in 17 files with native Luau execution enabled. New fixtures cover nullary call ordering and count, a real method call with receiver and arguments, zero-trip effects, different upvalue/member/lookup, distinct exits and unknown guards. No previous pass was lost. This is not the official complete Nightmare run or a similarity result. No separate Obfuscated run, timeout or scoring changes, or merge.

## Independent module-graph check

On the same before and after engine builds, the stock `module_graph/O1g1+x6+o4` check compared all [nine frozen bytecodes](module-graph-o1-inputs.sha256) before either decompilation. It moved from **0/1 (0 of 1 expected output lines) to 1/1** with the full observation matching. [Separate paired report](module-graph-o1-paired.json). Together with the cases above, the focused sample is **15/17 → 17/17**.
