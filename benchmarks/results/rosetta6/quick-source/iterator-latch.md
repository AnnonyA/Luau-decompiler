# Guard regions sharing a generic iterator continuation

Change [`5e8fbe7`](https://github.com/AnnonyA/Luau-decompiler/commit/5e8fbe7b9402908e8d86673c0c51ecb8429f87c5), after `131844a` on draft #106. Rosetta 6 at `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick fingerprint `288340af7fce3175`, stock Luau 0.747 and Node 22.23.5. No scoring, profile or corpus changes; no Obfuscated.

| Scope | Official Quick similarity | Same 1,262 passing rows | Behavior |
|---|---:|---:|---:|
| Previous PR head → candidate | 81.45774168% → 81.50753240% | 81.47008563% → 81.51706835% | 1,264/1,264 → 1,263/1,263 |
| Pinned main → candidate | 81.23142556% → 81.50753240% | 81.24062368% → 81.51706835% | 1,263/1,263 → 1,263/1,263 |

[Official Quick JSON](iterator-latch-quick.json), [paired incremental evidence](iterator-latch-paired.json), [cumulative evidence](iterator-latch-cumulative.json). No engine regression or newly lost exact call trace. The only changes in eligibility come from the original of `gauntlet/seed24713` hitting the stock VM memory cap in different profiles; both engines emit the same source byte for byte on all six saved stress inputs. The official report uses engine outputs indexed by exact input hash with stock CLI fallback. Replay timing is not engine timing.

All six changed Quick outputs improve. The stock CLI's [direct `loop_exits` run](iterator-latch-loop-exits.json) passed 6/6 before and after, improving 71.24884% → 81.13088%. Under O2g2 the whole output goes from 299 to 221 lines. In `m`, the alternates meet at native PC 60's generic iterator step. Every in-region incoming edge carries the same iterator-control value from that step, and neither the guard nor either body writes the slot. An unrelated preheader's initial iterator state is not treated as the current iteration's value. The proof is specific to the active generic iterator, not an arbitrary join with other incoming edges.

TypeScript and 187 focused tests passed. The [independent authored control](iterator-latch-authored.json) passed 6/6 before and after. It exercises skip branches, short-circuit lookup effects (including stateful and throwing metamethods), continuation to the next item, and a multiple return with a nil hole. All [six exact-byte controls](iterator-latch-exact.txt) match stdout in the original and both round trips. Reproduce directly using the unchanged runner command in [baseline instructions](README.md).
