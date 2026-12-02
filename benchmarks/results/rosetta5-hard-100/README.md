# Rosetta 5: Hard Quick and Hard Full

Both complete behavioral benchmarks passed every profile on the same LUVEX engine tree.

| Tier | Pass | Mismatch | Timeout | Suite | Unmodified report |
| --- | ---: | ---: | ---: | --- | --- |
| Hard Quick | 1,062/1,062 | 0 | 0 | `fda861e9c6645986` | [JSON](luvex-hard-quick.json) |
| Hard Full | 12,462/12,462 | 0 | 0 | `392df08259c2d2e7` | [JSON](luvex-hard-full.json) |

- Published engine commit: [`761776c`](https://github.com/AnnonyA/Luau-decompiler/commit/761776c7c79146f1b0a9b33ff1e0cd0c804aade7).
- The reports identify the original local validation commit `d8ec7eaf13873ea4cb51c61705a982104aa229c3`. Both commits have the identical Git tree `a212d1ad04aa82c3a8328ca3b66880d8263e9e5e`, including the engine and tests.
- Rosetta source: [`5806735`](https://github.com/Scrensayol/rosetta/tree/5806735e41e6ecfe236991bc06bffabb35459dd7), Luau 0.747. Runner SHA-256: `ade9979f24bb880b336da2dc97d32dcb6ab5e6e166fb65e25cbe2916b08fe643`.
- Profiles: `O0g1+x5`, `O1g0+x2`, `O2g1+x4`, `O0g0+x1`, `O1g2+x3`, `O2g2+x5`. Project tests: 2,627/2,627. Obfuscated was not rerun.
- Behavior is measured against the finite Rosetta corpus. Source similarity is a separate metric.

## Reproduce

With the published engine checked out and built, use the binary built from the
pinned Rosetta checkout. From the Rosetta checkout, run one tier at a time:

```sh
RAYON_NUM_THREADS=6 ./target/release/rosetta bench --tier hard-quick --gallery \
  --out ./luvex-hard-quick --decompiler 'luvex=node /path/to/Luau-decompiler/dist/cli.js decompile {}'
RAYON_NUM_THREADS=6 ./target/release/rosetta bench --tier hard-full --gallery \
  --out ./luvex-hard-full --decompiler 'luvex=node /path/to/Luau-decompiler/dist/cli.js decompile {}'
```

## Report integrity

```text
bb85370a6ca645a01138a2331ab7a96ceb4a3e2f77fb923d8dd0ade6879a3ccf  luvex-hard-quick.json
c4b0754389514477ad0404deff94559e6812f878db16ca65310be18b2ebe8e5c  luvex-hard-full.json
```
