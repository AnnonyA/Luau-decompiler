# Rosetta 6 Nightmare: shared reader and dispatcher continuation

- Engine baseline: `abd96176eeee0c921879a124d37aa56536b64e79`. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`. The stock adapter saw the same frozen bytecode on both sides, after a SHA-256 check and byte-for-byte comparison.
- `services/O2g2+x7+o4`, SHA-256 `89a5710899fd9e6b764901a48b4899f08f8efb496e77efbd91c9adedb9b7879b`. Before: no output and an error indexing nil with `d`. After: the exact expected warning and final observation, `rosetta: the main chunk yielded and nothing resumed it`. This is the original's stock scheduler outcome, not a recovered timeout.
- `roblox_input/O2g2+x7+o4`, SHA-256 `e37453e5ba3106b1225f1435b41892e65853d595b46ae0a0ec58fe7bda8255e2`. Before: no output and an error calling nil. After: all six exact lines and normal return.

| Paired profile | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O2g2+x7+o4](services-roblox-o2-paired.json) | services, roblox_input, events, closures, dead_code, numbers | 4/6 | 6/6 |
| [O1g1+x6+o4](services-roblox-o1-paired.json) | module_cycle, module_graph, strings, dead_code, captured_args | 5/5 | 5/5 |
| [O0g1+x7+o1](services-roblox-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Focal sample** | | **17/19** | **19/19** |

The first change proves that duplicated reads of the same upvalue converge at a single fixed nullary call, with any differing scratch unobservable. It leaves the callee's effects and the loop's real latch in place. The second retains the native backedge poll while redirecting it to a matching record reload; the alternate predecessors must already commit the same state field. It neither moves those stores nor issues an extra table lookup. The first change alone passed services; the dispatcher continuation recovered roblox_input.

References consulted: [official Luau 0.747 VM](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp#L3022) and [Tovek ce2ea332](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/src/lifter.rs#L1441). These are independent TypeScript proofs.

Validation: TypeScript build, whitespace check and 234 tests across 17 files with native Luau execution. New runtime fixtures verify effects in order, zero-trip behavior, captured callee identity, and a single observable record lookup after each state write. Distinct upvalues, observed scratch, different lookup operands and different state fields stay uncombined. No old pass was lost; no Rosetta changes, separate Obfuscated run, timeout changes or merge. This is a focused comparison, not a new full official score.
