# Nightmare: preserve a detached return with its open result pack

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `723f3666a8abfa7611f9a202960a389d4ef7371c`. Both engines checked the original frozen bytes with SHA-256 and byte equality before the unchanged stock adapter ran.

`numbers/O2g2+x7+o4`, SHA-256 `7487b25e821f32d089e83d91b59cf67c214c48424a298902829cac9c87dbe81d`: **mismatch → pass**. Baseline emitted zero expected lines and errored by calling a number. Candidate emitted all six expected lines and returned normally.

The native dispatcher has a terminal arm that sets up a range and returns the results of a call. Its setup spans more than 12 control-flow blocks, so the previous proof misclassified the route through an adapter as a loop break. This executed a different post-loop call with a noncallable value. The larger bounded proof is used only when a postdominator owns an immediate open-result call and the open return at the same base. Every path still has to terminate without reaching the loop or its normal follow. Neither the return pack nor its producer is changed.

| Stock sample | Baseline | Candidate |
| --- | ---: | ---: |
| `dead_code`, `numbers` at `O2g2+x7+o4` | 1/2 | [2/2](terminal-pair-o2.json) |
| Three unchanged `O1g1+x6+o4` cases | 1/3 | [1/3](terminal-pair-o1.json) |
| Eight previously passing `O0g1+x7+o1` cases | 8/8 | [8/8](terminal-pair-o0.json) |
| **Focused total** | **10/13** | **11/13** |

The minimized decoded-bytecode fixture preserves the jump adapter so reconstruction, rather than normalization, owns the proof. Its positive failed at the baseline and now returns three values including the nil in the middle, with one callback effect. The control passes on both versions: a competing path can still return two fixed values, with no extra callback. The separate Obfuscated tier was not run. This is not the official full Nightmare result.

Build and 159 focused tests passed, including the positive and competing-return fixtures.
