# Libraries: preserve Middleclass's wrapper argument pack

| Candidate | Value |
| --- | --- |
| Middleclass engine | `50944e3076b7e796e917f931fa29e0b6383a7bc3` |
| Engine tree | `6c1aa39971af95e4b2e90b97c3653283ad574751` |
| Standalone adapter regression fix | `d9bc1e967665c6bd0ca0bb05c171f715e38601ee` |
| Prior Libraries head | `7c45cf9d0f16db1a6a823be08484fca0d5afa8ed` |
| Rosetta / Luau | `cfbdabca80a74b7742aa39bd62483c5b6075c5ac` / 0.747 |

**Middleclass / O2g1+x7+o3**, SHA-256
`22e7d91e23690d2360532530757f97616a0c7d2885437e55fd96d1db0ab8dc44`:
the identical frozen input went from 0 of 118 expected lines and a nil
read to **118/118 lines and a pass in two stock replays**. Thirteen
existing passing library profiles were also replayed without loss.
Option / O0g1+x7+o1 still emits and recompiles but does not pass.

A trace of the original bytecode confirmed the receiving dispatcher
has a table at R25 (p11 original PC 3516). In the emitted version, the
outer wrapper instead put the keyed argument count and the open list in
separate objects. This dropped the positional arguments when unpacking.
In p21 the truth selector at original PC 214 precedes two identical
GETVARARGS/SETLIST packets into the same table. The new pass discards the
selector only after proving the two lanes perform the same operations,
using identical operands, including both outcomes of any following
truth tests through their actual convergence. Operations run once,
table identity and the open arity are preserved, and different
continuations are not joined. No values are inferred from reference
source.

The independent adapter fix avoids needless control-flow layout when
a numeric adapter already targets the required entry. The mutable
guard regression retains the actual write/test and result 99. The
adapter fix alone passed 4,708 unit tests (38 skipped) and all 13
prior stock controls, with both remaining mismatches unchanged. The
combined build and 22 native-targeted tests passed, including keyed
field retention, nil holes and a distinct-arm control.

Combined full unit suite: 4710 passed | 38 skipped (4748).

This is not an official run. Fourteen historical mismatches now have
focused stock passes, while the last complete official Libraries
result remains **13/57**. No changes to Rosetta, profiles, test cases,
limits or scoring; no separate Obfuscated tier and no merge.
