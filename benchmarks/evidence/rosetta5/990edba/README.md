# Rosetta 5 verification of LUVEX `990edba`

Engine: `990edba96bf8f2e336f1738c6b22fd4346b77f06`. Unchanged Rosetta: `5806735e41e6ecfe236991bc06bffabb35459dd7`, Luau 0.747. Profiles: O0g1, O1g1, O2g1, O0g2, O1g2, O2g2.

[GitHub Actions run 46405114128](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46405114128) tested Quick then Full with four Rayon workers. `parallel-first.zip` is an unchanged copy of Actions artifact 15376092039, including both full JSON files, galleries, console output and provenance.

| Tier | Suite hash | Result | Status |
|---|---|---:|---|
| Quick | `129598ee2db56d2e` | 1058/1062 | Four `limits_constants` decompile timeouts |
| Full | `16300d0b4cefd55f` | 12461/12462 | One `limits_constants` decompile timeout |

Neither score is 100%; there were no trace mismatches.

SHA-256:
- Archive: `e1bd09f1808f45122ef7e39bc238420dee95bd15bb7e9722499191c7939a84eb`
- Quick JSON: `06c56ae1bcb6bc96b999c7a4f500d149ed926a8957c30ea8bd31f48171c6d5e1`
- Full JSON: `cbf604d46811275a0a0c10cfaac212c39de703b0b1d260fed656252b26079091`
