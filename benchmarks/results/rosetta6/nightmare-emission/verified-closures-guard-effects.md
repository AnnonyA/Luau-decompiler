# Nightmare: preserve recurring loop tests and dead-result calls

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `935ed20ad94900aaa5e8a6da8a3b3f22c4c27305`. Candidate: this commit.

The unmodified adapter and stock checker received the same frozen `closures/O0g1+x7+o1` input, SHA-256 `01ca627cd392287faea1a1e88a7441645424527a1cb88a56d76707256b281636`. The candidate adapter verified its input by SHA-256 and `cmp` before invoking the stock adapter. The other three cases retain the frozen hashes in the earlier [paired report](paired-o0g1-x7-o1.json) and [nan comparison report](verified-nan-array-owner.md).

| Case | Before | After |
| --- | --- | --- |
| closures | Mismatch: no output, nil call | Pass: all four rows, including the two-result `15\t20` |
| dead_code | Pass | Pass |
| nan_comparisons | Pass | Pass |
| numbers | Pass | Pass |

Same four inputs: **3/4 → 4/4**. This is a focused stock check, not an official full Nightmare result. See [the candidate result](closures-guard-effects-after.json).

1. In proto 26, two first pretests at normalized PCs 948 and 1108 branched into the same body, which returns to a third pretest at PC 1026. Preserve the exact ordered comparison, move and truth guard, require the same continuations, and select the copy reachable from the body without crossing the entry or exit. This restores the inner string decoding loop. In isolation the change produces three correct rows, but still drops the first print and does not pass ([intermediate report](closures-pretest-only.json)).
2. In proto 2, value-only speculation swallowed the effect of a one-result, open-argument CALL when its result had no users. Now that shape declines speculation and emits the chosen arm as statements. The effect and original argument arity survive.

Build and 100 focused tests passed. The synthetic test executes the original and normalized native loop bytecode with zero, one and several iterations, and verifies that a different recurring guard is not merged. The effect test exercises open arguments with a trailing nil, both selected arms and an unchanged used-result control. Both new positive checks failed on the baseline and pass afterward. No edits to Rosetta or execution of the separate Obfuscated tier.
