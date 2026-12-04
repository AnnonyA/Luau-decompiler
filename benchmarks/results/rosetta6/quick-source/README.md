# Rosetta 6 Quick source similarity

Coordination: [issue #105](https://github.com/AnnonyA/Luau-decompiler/issues/105). Base: `4b9b8667b7be349a911aa35ec10b2e0c89e34f97`. Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick fingerprint `288340af7fce3175`, Luau 0.747, Node v22.23.5. No corpus, profile, or scoring changes; no Obfuscated run.

| Engine | Official Quick similarity | Cases passing | Similarity on the same 1,262 passing rows |
|---|---:|---:|---:|
| [Base](main-quick.json), stock adapter | 81.23142556% | 1,263/1,263 | 81.23599969% |
| [Open-result change](open-results-quick-replay.json), official runner replaying engine outputs | 81.24374214% | 1,264/1,264 | 81.25659973% |

The [paired report](open-results-paired.json) identifies exact input hashes, affected rows, and their score changes. The change affects 70 common passing rows; all 70 improved. No changed output lost a previously exact call trace. Unchanged output receives the same score in both columns to avoid noise from Rosetta's stock diff deadline. The runner still uses the unmodified Quick tier, profiles and scorer.

Eligibility differs only for `gauntlet/seed24713` because the **original** hits the stock VM memory limit in different profiles. The baseline and candidate produce byte-identical text on the same saved bytes for all six of those profiles. The extra eligible pass is not claimed as a behavior improvement.

The [initial FIFO trial](open-results-quick-fifo-trial.json) hit its adapter's queue timeout on `limits_jumps/O0g1`; that score was not accepted. A [direct stock-adapter rerun](open-results-stock-limit-control.txt) on the saved bytes completed both versions, matched the candidate replay text, and passed both round trips. The canonical replay adapter serves only saved decompiler outputs keyed by exact bytecode SHA-256; uncertain or missing keys fall back to the stock adapter. It never reads an original to generate code. Replay CPU timings are not engine timings.

## Change and controls

[`82bc5f8`](https://github.com/AnnonyA/Luau-decompiler/commit/82bc5f8c76da78d6ef4ca970c2c726ae25dff4d7) removes a call fence only where the consumer requires a true open result packet and the local callee cannot be narrowed to one return. Scalar contexts keep their fences. Compiler references: [Luau 0.747](https://github.com/luau-lang/luau/blob/c87565b8b0db5d5d5bfd2b8b00ad6573e5d06d9f/Compiler/src/Compiler.cpp), [older supported pin](https://github.com/luau-lang/luau/blob/9d7748a4f324213a18cb8283fa2a77c330225fa0/Compiler/src/Compiler.cpp), [Tovek capture/effect invariants](https://github.com/Kiet1308/Tovek/blob/77edf387bf280a2f4d46d57ac85d5c4f071b763f/ast/src/deinline_safety.rs). No Tovek source was copied.

Typecheck and 37 focused tests passed. Independent authored inputs held effect order, nil positions and multiple-return arity in all six profiles. Full-suite cases that hit the default wall-time limit were rerun individually (parallel-assignment, temporary provenance and single-template-field controls passed).

[Local combined controls](behavior-overlap-exact.txt) ran the behavior branch at `0544f1a`, then both source prototypes overlaid on a checkout of that SHA; both trees matched 18/18 identical-input observations. The proposed integration order is behavior first, with source changes in separate commits. No remote behavior branch was modified.

## Reproduce the baseline

Build the pinned Rosetta checkout with Rust 1.100.0 and its lockfile and build LUVEX at the recorded revision. Inside Rosetta:

```sh
ANNONYA_DIR=/path/to/built/Luau-decompiler RAYON_NUM_THREADS=9 \
  target/release/rosetta bench --tier quick \
  --decompiler 'luvex=./adapters/annonya.sh {}' \
  --version 'luvex=4b9b8667b7be349a911aa35ec10b2e0c89e34f97' --gallery --out results
```

The same stock command with the source commit and its built checkout reproduces the engine variant directly. The report above used the stock runner with [a byte-keyed replay](replay.py), built from exact decompiler outputs with [this indexer](build-replay.py), as a second validation independent of the FIFO trial. As noted, the original's memory eligibility and the stock score's diff deadline can vary under load.
