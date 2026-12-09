# Rosetta 6 Nightmare Libraries: t, dense control-flow indexes

Focused stock round trips for `libraries/t`, profile `O0g2+x6+o2`. This is not a tier report and the case does not pass.

- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, original `adapters/annonya.sh` (`61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551` SHA-256), serial with `RAYON_NUM_THREADS=1`.
- Baseline: `cf80989f25fff3b6557e27419d15dff11a33caa5` plus exactly the two-file delta of `b430eb95642f66bc326536511641429c92d0e57a`; tree `0f45d25b7c34e021f85be06351ee6274c0e1c93c`. [Stock baseline](before.json) timed out (44.475 s total).
- [Candidate 1](after.json) and [repeat](repeat.json) ran on the same engine sources. Both emitted but failed to recompile: Luau exhausted its 200 local registers at line 3718 (`field5182)). Round trips took 42.618 s and 42.687 s total, including original preparation; these wall figures are not standalone decompilation times.
- All captured input bytes compared equal to the baseline; SHA-256 `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72`. Both stock outputs matched each other and the baseline diagnostic CLI output after timestamp header removal; SHA-256 `29340f9d42049d2193f32850b264b5a9014c2b006a95662352f10453d93e6970`.
- Only the constant-propagation PC lookup and unique-predecessor bookkeeping changed between measured engines. The transfer order, merge rules, opcode boundaries and stock runner budgets are unchanged. The previously published lifetime delta is included unchanged for reproduction; the branch is an isolated performance candidate, not an integration to main.
