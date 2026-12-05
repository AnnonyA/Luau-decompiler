# Nightmare: private keyed records with an open vararg tail

- Rosetta 6 pin: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Nightmare suite fingerprint `32d8b442d145c0c7`; Luau 0.747.
- Engine before: `2a3d39ac0d57fb711bf883b9f407e11b7fd3d1b7`. Candidate: this commit.
- Profile: `O0g1+x7+o1`; `nan_comparisons` input SHA-256: `2908b6982e2ff0b9701b245e59d104e08f2976fcc9b2bb11f708164185cce61b`. The stock adapter received the same bytes in both runs, with the candidate adapter input checked by SHA-256 and `cmp`.

| Case | Before | After |
| --- | --- | --- |
| nan_comparisons | Mismatch; 60/253 expected print rows match positionally; 192 emitted rows differ and final row missing | Mismatch; 252/253 rows match positionally, all emitted rows exact; final row missing |
| dead_code | Pass | Pass |
| numbers | Pass | Pass |

The two controls have frozen input hashes listed in the earlier paired report. This is a **2/3 to 2/3 targeted stock verdict**, not a new case pass or a complete Nightmare result. The candidate still errors calling nil before the last expected `count\t102` row. The first mismatching row of the baseline was row 37; it was missing the final nil in a nine-value print.

The input contains one fresh table with a keyed store after a guarded calculation and an immediately returned open `SETLIST`. The old emitter separated the keyed store from the returned table, losing the stored arity. Keep the constructor through the branch only if all predecessors are part of the private region, all keyed writes occur at the common sink, the table hasn't escaped or been redefined, and the tail is the adjacent native `GETVARARGS`/open `SETLIST`/single-value `RETURN`. The prior proof for open CALL constructors stays intact.

The same minimal native bytecode fixture fails before and passes after; a control with allocation at the common join passes before and after. Both exercise two branch effects and two arguments including a trailing nil. Build and 70 targeted tests passed with the pinned native Luau VM. No separate Obfuscated tier, limits, score, cases or runner changes.

See [before](nan-vararg-before.json), [after](nan-vararg-after.json), and [prior stock controls](paired-o0g1-x7-o1.json). Next: diagnose the remaining missing iterator call in the same frozen input.
