# Nightmare: preserve open returns through terminal capture closes

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747, baseline engine `6725a23a7b3e57d1aa1920eed397751848de8dc2`. Candidate is this commit.

`strings/O0g1+x7+o1` used frozen bytecode SHA-256 `a02d3b0edd74cdc87f242c05d104389c0a39209b15ea6500bcc303d9ffa4bea1`. The stock adapter ran only after the guard checked the profile-generated input's SHA-256 and exact bytes against the frozen input. [Before](strings-terminal-pack-before.json), [after](strings-terminal-pack-after.json).

Before, both of the original terminal CALL paths closed captures before their shared open RETURN. Emission joined the results through one scalar temporary instead: all eight expected print rows matched, but the result had a spurious nil. After, each branch returns the original open pack; no extra nil. The focused stock check went **7/8 → 8/8**, with all seven previous passes retained: `dead_code`, `nan_comparisons`, `closures`, `control_flow`, `inlining`, `evaluation_order` and `numbers`. This is not the complete Nightmare score.

The proof allows a suffix of CLOSEUPVALS before a direct open return, where there is no intervening native operation and the return frame does not read a REF slot. Source return evaluates the callback first and only then exits the frame, matching the capture lifecycle. A shared terminal CALL remains ineligible after a close, because reentry there could observe the closed cell. A minimal native regression checks zero results and three results including nils, keeping the callback's mutation visible to the escaped closure; a fixed single-result control still returns exactly one nil.

Build and 116 focused tests passed. The new open-arity runtime test fails on the parent and passes on the candidate; the fixed-arity control passes on both.

No changes to Rosetta, its cases, profiles, runner, limits, or score. No separate Obfuscated tier run.
