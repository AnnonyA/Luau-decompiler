# Rosetta 6 Nightmare: dispatcher entry and typed concatenation

- Baseline engine `db95230cb7b6d13add98f79efb62dfce366d5748`; candidate engine tree `7bcdd1c0ebb547b1751e7a195f1c48806ceafd49`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747, Nightmare fingerprint `32d8b442d145c0c7`.
- Exact paired input `roblox_round/O2g2+x7+o4`, SHA-256 `100324a12b759c5ff3fe48fdd7daf2dd1ab338be8f9b6e302f3cd9fb1ed81a5f`. Both invocations compare their input byte-for-byte against the frozen blob before running the stock LUVEX adapter.
- Before: 0 of 19 expected output lines. A dispatcher-only intermediate emitted all 19 lines but two statuses ended at `Player1`. After: the official per-case comparison passes, including both `Player1 wins!` statuses and the end-state output. No expected output or original source is used by the engine.

| Paired profile | Cases | Before | After |
| --- | --- | ---: | ---: |
| [O2g2+x7+o4](roblox-round-o2-paired.json) | roblox_round, roblox_names, services, roblox_input, events, closures, dead_code, numbers | 7/8 | 8/8 |
| [O1g1+x6+o4](roblox-round-o1-paired.json) | module_cycle, module_graph, strings, dead_code, captured_args | 5/5 | 5/5 |
| [O0g1+x7+o1](roblox-round-o0-paired.json) | closures, control_flow, dead_code, evaluation_order, inlining, nan_comparisons, numbers, strings | 8/8 | 8/8 |
| **Focused** | | **20/21** | **21/21** |

The reader reuses only equivalent copied numeric prefixes and preserves method lookup, call arity, arithmetic effects, and the exact copied exits. The dispatcher has a large cyclic region reached through two entries. A bounded acyclic prefix of one outside edge is copied up to the shared header, preserving the effects and live register values of both entries rather than assuming they agree. The typed loop then shares equivalent first-trip and repeated entries only after proving the lookup, type comparison, modulo, fallback and exit paths; it does not add a concatenation not present in the bytecode.

Native controls cover zero and repeated trips, differing first arguments and arithmetic products, differing length exits, open scratch, and an early return that must not enter the shared cycle. TypeScript build and whitespace validation passed, plus 247 tests across 18 files. No previous pass lost. No changes to Rosetta or timeouts, no separate Obfuscated tier, and no merge. This focused report does not replace the full official Nightmare score.
