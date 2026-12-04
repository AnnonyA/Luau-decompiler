# Share guard lanes with the same native loop region

Source commit [`04c57fa`](https://github.com/AnnonyA/Luau-decompiler/commit/04c57fa717e1fbc118e0f0c7ce0e5b4d9c24bd4a). Same Rosetta Quick pin, Luau, and unmodified scorer as [the baseline and open-result change](README.md).

| Comparison | Stock Quick similarity | Same passing rows | Similarity on those rows |
|---|---:|---:|---:|
| Open results → guard regions | 81.24374214% → 81.38200601% | 1,262 | 81.25542932% → 81.38491249% |
| Initial main → both source changes | 81.23142556% → 81.38200601% | 1,261 | 81.24415652% → 81.39435876% |

[Official runner output](guard-regions-quick-replay.json) used byte-keyed replay of actual decompiler outputs. [Incremental](guard-regions-paired.json) and [cumulative](cumulative-paired.json) reports compare identical input bytes and the stock score. Initial and final both pass **1,263/1,263** with **zero observed engine behavior regressions** and no lost exact traces among the changed common rows. The only eligibility shifts are in the original `seed24713` hitting the stock VM cap; both engine trees produce identical text in all six memory-sensitive profiles. The change touches 85 common rows versus the first candidate (62 score gains, 2 losses, 21 ties).

A guarded lane can be consolidated when the copies agree under lexical identity and share original instruction evidence. The earlier predicate remains first and later predicates remain lazy. The common loop stays in the selected arm; this does not merge distinct closures, call sites, or cells merely because they print alike. The Tovek [region recovery implementation](https://github.com/Kiet1308/Tovek/blob/77edf387bf280a2f4d46d57ac85d5c4f071b763f/restructure/src/region.rs) informed the review; no implementation was copied.

- [Stock Bump check](guard-regions-bump-check.json): 6/6 before and after. On the exact `bump/O2g2` bytes, emitted `World:update` shrank from 1,064 to 481 lines. This demonstrates a specific recovered region, not the suite score.
- 24 focused tests passed. The project-authored guard control preserved short-circuit effects, the error path, loop effects, and nil in the return packet on all six saved bytecode profiles.
- [Combined behavior-lane checks](behavior-overlap-exact.txt): both trees passed all 18 observations at BEHAVIOR `0544f1a`. No files overlap; exact call arity and CFG joins remain integration checks. No merge to main or writes to a behavior branch.
