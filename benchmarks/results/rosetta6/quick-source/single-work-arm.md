# Rosetta 6 Quick: put the work on the only arm

- Pinned main: `4b9b8667b7be349a911aa35ec10b2e0c89e34f97`.
- Prior validated draft head: `901a74a920bd0e5bf15661f485501bb3d7e65192`.
- Change: `d9a1fdc169749d0474d87765d84745d5c3cc05df`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick `288340af7fce3175` (211 programs × 6 unmodified profiles), Luau 0.747, Node 22.23.5. No Obfuscated.

| Comparison | Official similarity | Same passing profiles | Behavior |
| --- | ---: | ---: | ---: |
| Previous head → candidate | 81.52679273% → 81.53269574% | 81.53318740% → 81.54527751% (1,262) | 1,264/1,264 in each run |

The bytecode sometimes puts all the work on the non-fallthrough edge of a joined conditional. The empty arm is not a source construct worth recreating. The reconstruction now puts the nonempty arm in the consequent only when it can remove an outer `not` and recover the positive predicate. It never adds a new negation. Removing an outer `not` in a truth test preserves evaluation count, order, and short circuit. The code does not swap operands, replace an ordering comparison with its opposite (which is wrong for NaN), or infer dead source. No AST/declaration/naming modules changed.

On the six frozen `deep_branches` profiles, the stock scorer moves from 84.11883% to 86.85169%; O2g2 goes from 2,263 to 1,963 lines. The inactive `false and …` terms in the source aren't present in the bytecode and weren't reconstructed. Independent fixture checks cover throwing and nonthrowing metamethods, NaN, a guard with an observable call, and a return with a nil hole. Original and both rebuilt outputs match on all six profiles. The companion unit test pins the inputs and checks that the guard and comparisons survive without a vacuous arm. The candidate compiled and passed all 270 focused tests.

The narrow change affects 96 profiles across 29 programs, with no engine or exact-call regressions. Among the 1,262 common eligible profiles, the same 1,236 preserved exact official call traces in both runs. Four eligibility changes (two in each direction) came only from the original program's memory limit on `seed24713`. LUVEX emitted bit-identical source from all six of its frozen inputs; the independent rebuilt observations also match. The broad version that introduced negations was rejected: its same-case score declined.

- [Official Quick report](single-work-arm-official.json) and [paired comparison](single-work-arm-paired.json).
- [Per-profile deep-branches scores](single-work-arm-deep.txt).
- [Exact behavioral controls](single-work-arm-exact.txt) and [standalone seed24713 results](single-work-arm-stress.txt).
- [Fixture and checks](../../../../tests/single-work-arm.test.ts).

Reproduce the stock run from the pinned Rosetta checkout with the built Node 22 LUVEX checkout in `ANNONYA_DIR`:
```sh
target/release/rosetta bench --tier quick --decompiler 'luvex=./adapters/annonya.sh {}' --gallery --out /tmp/luvex-quick
```
The archived comparison used the same stock harness/scorer with exact engine stdout replay by bytecode SHA-256 and fallback to the LUVEX adapter. The paired comparison uses equal input bytes and excludes neither branch simply because it changed source; it compares cases that completed in both official runs.

Reference check: the truthiness branch uses the existing operand and chooses
between successors ([Luau 0.747 VM](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp));
[Tovek's lift at ce2ea332](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/src/lifter.rs#L1249)
also represents branch polarity separately from the value. No reference code
was adapted. The local change concerns how the already-correct edges are
presented after LUVEX emits their respective blocks.
