# Rosetta 6 Nightmare: copied type frontier before concatenation

- Baseline engine `9b7529b08653830e948da057c25efb52bb2a2b59`; Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`.
- `roblox_names/O2g2+x7+o4`, exact bytecode SHA-256 `92a6babcfa3abff30561b07f29259566f8c9d7cf106d04e37282422f4e9e61f2`. A byte-for-byte guard checks the frozen input before invoking the stock adapter on either engine.
- Before: returned normally but emitted `luna,1.5,a,b,c,1,2,3` in the final field. After: returned normally with the original full line, including `luna joined,1.5,a,b,c,1a,2b,3c`. No expected output was used in the engine.

| Paired profile | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O2g2+x7+o4](roblox-names-o2-paired.json) | roblox_names, services, roblox_input, events, closures, dead_code, numbers | 6/7 | 7/7 |
| [O1g1+x6+o4](roblox-names-o1-paired.json) | module_cycle, module_graph, strings, dead_code, captured_args | 5/5 | 5/5 |
| [O0g1+x7+o1](roblox-names-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Focused** | | **19/20** | **20/20** |

The missing concatenation loop uses two copies of the same native table lookup and type-test entry. The proof compares the FASTCALL argument and fallback call, the exact string-constant comparison with both successors, and any identical modulo step on the numeric arm. It keeps the original concatenations, the native latch, and the zero-trip exit. It does not infer a type based on the source fixture or replace a runtime type check. A minimal metamethod fixture checks read order and count, mixed strings and numbers, and zero-trip behavior. The controls reject different literal comparisons and different fallback functions.

Validation: TypeScript build, whitespace check, 237 tests in 17 files, including native Luau execution. No previous pass lost; no edits to Rosetta or timeouts, no separate Obfuscated run, and no merge. This is a focused behavior report, not a new official complete Nightmare score.
