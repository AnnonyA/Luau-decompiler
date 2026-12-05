# Rosetta 6 Quick: receiver-first shared guards

- Pinned `main`: `4b9b8667b7be349a911aa35ec10b2e0c89e34f97`
- Previous verified head: `50ec6cee8931f6a1551bc86c3c8ee8739d04b0b7`
- Code and tests: `9afbecfcba2fd4d781d4b0ef68a7063e2c3e1f34`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick `288340af7fce3175`, 211 programs × 6 unchanged profiles. Luau 0.747, Node 22.23.5, Rust 1.100.0. No Obfuscated.

| Comparison | Official similarity | Same passing profiles | Behavior |
| --- | ---: | ---: | ---: |
| Previous head → candidate | 81.50753240% → 81.52679273% | 81.51706835% → 81.53886277% (1,262) | 1,263/1,263 → 1,264/1,264 |
| Pinned main → candidate | 81.23142556% → 81.52679273% | 81.23142556% → 81.52942851% (1,263) | 1,263/1,263 → 1,264/1,264 |

There were no engine regressions or lost exact call traces. The eligible counts differ only when the original of `seed24713` hits Rosetta's existing memory limit. All six of its input hashes and before/after source hashes are in the paired report. Call traces were exact on 1,238 eligible passes in the candidate run; the extra eligible profile is not a behavior fix.

The CFG already established two single-entry arms and proved intermediate definitions dead at block exit. An unnamed temporary that saves a receiver before evaluating its key should not stop reconstruction of that region. This tightens the existing reconstruction proof: one scratch at the first evaluated operand, no source local metadata, and the existing scope-aware single-use fold must eliminate it. Nothing rewrites the key or moves it before the lookup. The stock scorer on the same six `loop_exits` bytecodes gives 81.131% → 85.715%, 6/6 passing with exact call traces on both. O2g2 output shrinks from 221 to 193 lines. No other regular Quick profiles changed source. This is a CFG change, not a declaration, naming, or AST cleanup change; there is no file overlap with the separately tested declarations/expressions lane.

### Evidence

- [Official Quick output](receiver-first-guards-official.json) and [stock gallery](receiver-first-guards-gallery.json).
- [Exact-byte pairs versus the previous head](receiver-first-guards-paired.json) and [versus pinned main](receiver-first-guards-cumulative.json).
- [Direct two-case stock report (12/12 both)](receiver-first-guards-target.json).
- [Six exact behavioral observations](receiver-first-guards-exact.txt) hash the input and the identical observation from original, previous, and candidate. The fixture changes the receiver during concatenation, raises from the key, and returns a nil hole. [Fixture bytes and source](../../../../tests/fixtures/guard-scratch/); [unit and frozen bytecode shape tests](../../../../tests/guard-scratch.test.ts).

To reproduce the official measurement, build LUVEX with Node 22 and run the pinned Rosetta CLI with `ANNONYA_DIR` set to that checkout:
```sh
target/release/rosetta bench --tier quick --decompiler 'luvex=./adapters/annonya.sh {}' --gallery --out /tmp/luvex-quick
```
The archived run used exact engine stdout replay keyed by input SHA-256, falling back to that same adapter on a cache miss. Both runs used the stock Quick harness and scorer. For the paired report, bytes were compared by case and profile before scoring; identically emitted source retained its baseline score rather than taking a diff deadline change as a gain.

TypeScript built cleanly; 178 focused tests passed and three optional native CLI tests were skipped. The six independent Rosetta native controls passed.
