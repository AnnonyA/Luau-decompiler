# Nightmare: preserve arrays filled with open results across scratch guards

- Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747.
- Engine baseline `ed991b2c9b13569708daececfc7b35b97f82aded`; candidate is the commit containing this report.
- `nan_comparisons/O0g1+x7+o1` input SHA-256 `2908b6982e2ff0b9701b245e59d104e08f2976fcc9b2bb11f708164185cce61b`. Both runs use the stock adapter and case checker, with adapter input checked against an identical frozen byte file by SHA-256 and `cmp`.

| Case | Before | After |
| --- | --- | --- |
| nan_comparisons | Mismatch, 252 exact rows; no final `count\t102` | Pass, all 253 rows including the final count |
| dead_code | Pass | Pass |
| numbers | Pass | Pass |

Same three inputs: **2/3 → 3/3**, not an official full Nightmare run. [Before](nan-vararg-after.json), [after](nan-array-owner-after.json). The two control hashes are in the [original paired report](paired-o0g1-x7-o1.json).

In prototype 12 both arms populate a single private native allocation (normalized PC 2916) with an open `SETLIST` (PCs 2929 and 2940). The old source assigned each open result table to a temporary. On a join path the original empty table was read instead, producing a nil iterator at CALL PC 1215. The proof now walks every bounded, acyclic predecessor path to an open fill and allows the same source local to receive the constructor result only if the native allocation dominates the fill and has not been exposed, captured, redefined or already written. The existing proof for a same-shape diamond remains as a fallback.

Build and 72 targeted tests passed. The added minimal fixture exercises both fill arms, keeps effects in their own branch, and preserves three results with a nil in the middle. The fixed-tail form is a control that passes on both engines. No case, profile, runner, limit or score changes; no separate Obfuscated run.
