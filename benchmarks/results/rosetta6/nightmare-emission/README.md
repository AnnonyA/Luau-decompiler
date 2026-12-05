# Nightmare mismatch investigation: numeric entry lanes

Coordination: [issue #105](https://github.com/AnnonyA/Luau-decompiler/issues/105).
Measured engine: `b3e649b4002f371c2b1e90e8d67ea06f4d975853`. Rosetta:
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Nightmare suite
`32d8b442d145c0c7`; Luau 0.747. These are **focused diagnostic results,
not an official Nightmare run or an engine change**. No separate Obfuscated
tier ran; the stock Nightmare profile itself includes its existing +o1 stage.

The untouched Rosetta `check` on eight stock programs with the exact
`O0g1+x7+o1` profile reproduced **1 pass and 7 runtime mismatches**:
seven outputs recompiled but printed nothing. [Baseline](focal-baseline.json)
and [frozen input hashes](focal-sha256.txt). Original profile input SHA-256s
were captured at the adapter entry. They independently matched stock
source transformation and compilation of the same case.

Five cases, `builtins`, `dead_code`, `evaluation_order`, `inlining`,
and `literals`, reach a `FORNPREP` that the structure and emission logic
does not recognize, then stop emitting the function. The taken prep
successor and the successful `FORNLOOP` successor do not identify the
same entry. In `dead_code` (normalized proto 16), PC 989 enters PC 990
or skips to PC 1450; its matching step at PC 1441 goes to PC 1002 or exits
at PC 1442. Do not skip the first lane or replay either packet: both
entries and exits can differ on other inputs. `control_flow` instead
stopped at an unresolved `JUMPIFNOT`; `closures` did not stop there.
`numbers` is an unchanged passing control for this profile.

A throwaway probe proved a common cold/hot prefix for `dead_code` and
allowed the outer emitter to resume beyond that prep. Original printed
`alive`; baseline returned without printing, and the probe errored at
a nil call without printing. Same input SHA-256:
`723ec28a04cde3e7d75de2a403d788544be50da9517e0357f06aa2dbd0eeffac`.
[Rejected probe result](focal-dead-code-rejected.json). No prototype code
landed. Next: reduce the split-prep/step shape using native bytes, prove
zero/one/many trips with distinct entry effects and return packets, and
trace the nil callee in the resumed function. A change must improve
verified runtime behavior before this branch proposes it for integration.

## Reproduce the baseline

Build the pinned Rosetta and LUVEX revisions. From the Rosetta checkout,
with `ANNONYA_DIR` pointing at the built measured engine:

```sh
RAYON_NUM_THREADS=1 target/release/rosetta check \
  --decompiler 'base=./adapters/annonya.sh {}' --profiles O0g1+x7+o1 \
  --work /tmp/nightmare-local --report /tmp/nightmare-local.json \
  cases/builtins.luau cases/closures.luau cases/control_flow.luau \
  cases/dead_code.luau cases/evaluation_order.luau cases/inlining.luau \
  cases/literals.luau cases/numbers.luau
```

To reproduce or archive the bytes without modifying the harness, use its
existing two stages for that same profile:

```sh
target/release/rosetta obfuscate cases/dead_code.luau --level 1 \
  >/tmp/dead-code-lowered.luau
target/release/rosetta compile /tmp/dead-code-lowered.luau \
  --profile O0g1+x7 -o /tmp/dead_code.luauc
sha256sum /tmp/dead_code.luauc
```
