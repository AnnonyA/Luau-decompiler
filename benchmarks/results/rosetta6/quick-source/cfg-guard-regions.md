# Multi-block short-circuit regions

Change: [`5b45f70`](https://github.com/AnnonyA/Luau-decompiler/commit/5b45f70572415953fc3706ccedfb50859be3435d). Previous engine: `f40da8b2` (engine of `04c57fa`). Base: `4b9b866`. Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick fingerprint `288340af7fce3175`, stock Luau 0.747, six original profiles and unchanged scoring. No Obfuscated.

| Scope | Official Quick | Similarity on common passing rows | Behavior |
|---|---:|---:|---:|
| Previous → current | 81.38200601% → 81.42610392% | 1,262: 81.39144250% → 81.44169141% | 1,263/1,263 → 1,265/1,265 |
| Main base → current | 81.23142556% → 81.42610392% | 1,263: 81.23142556% → 81.43159908% | 1,263/1,263 → 1,265/1,265 |

[Official raw result](cfg-guard-quick.json), [paired incremental report](cfg-guard-paired.json), [paired cumulative report](cfg-guard-cumulative.json). Every engine pass observable in both runs survived; there was no newly lost exact call trace. All raw changes in pass eligibility come from the original for `gauntlet/seed24713` hitting the stock VM's memory limit in different profiles. The two engines produce byte-identical source on all six saved stress inputs, so the increased denominator is not credit for a behavior fix.

The renderer now proves a single work region with one entry and one follow before emitting its short-circuit guard. For `bump/O2g2`, the two nested reconstructions share 34 and 29 native blocks with four backedges each. The printed `World:update` drops from 481 to 77 lines relative to the previous PR head. All six changed outputs, all in Bump, improved; `bump/O2g2` moved from 59.42157% to 71.76694% on identical bytecode. Early exits, extra entries, live boundary merges, guard setup, capture lifetime changes and open packs are deliberately excluded.

## Controls

- Typecheck and 210 directed tests passed with Node 22.23.5. The pre-existing capture test had asserted duplicated text that the earlier AST-only folding legitimately removes. It now asserts where the effect runs and still requires the O2 prelude to remain guarded.
- [Twelve exact-byte capture controls](cfg-guard-captures.txt) on fixture bytes from two compiler revisions preserve ordinary/mutable captured state and nested per-iteration captures. The original, prior engine and candidate have identical observed stdout.
- [Independent control](cfg-guard-authored.json) passed 6/6 on each engine, exercising overloaded comparisons, skipped effects, exception order, nested loops and an open nil-containing return.
- Bump, directly with the stock CLI adapter: [6/6](cfg-guard-bump.json). The [runtime check](cfg-guard-runtime.txt) confirmed byte-identical candidate output at all six changed bytecode inputs under Node 24.22.3 and 22.23.5.

The official result uses the stock Quick runner and [exact-byte output replay](replay.py) (captured from the actual engine with Node 24.22.3, changed rows rechecked with Node 22.23.5). Missing or ambiguous keys use the stock CLI adapter with Node 22.23.5. Timings in a replay are not engine timings. For a direct reproduction use the stock command in [the baseline instructions](README.md), with the build at `5b45f70`. Do not change the corpus, scorer or profiles.
