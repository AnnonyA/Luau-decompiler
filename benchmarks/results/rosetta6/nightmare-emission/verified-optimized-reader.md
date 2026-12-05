# Nightmare: share a copied numeric entry reader without skipping its comparison

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `5e2b24cfc3d7da4645d339ca29a69e05573bef5d`; candidate is this commit.

`dead_code/O1g1+x6+o4`, frozen bytecode SHA-256 `ba541447cf5ab436a90bfb3ce9fa2ebd77414415911eee21fae82d3cc7670511`: **mismatch → pass**. The baseline printed nothing and ended with `attempt to index nil with 'd'`; the candidate prints the original `alive` row and returns normally. [Before](optimized-reader-before.json), [after](optimized-reader-after.json). The baseline froze the bytecode supplied by the unmodified runner; the candidate required exact SHA-256 and byte equality before invoking the stock adapter.

The two entry lanes read the same upvalue and call it with no arguments and one result, then test that result against the same numeric constant. A match requires both comparison edges to have equivalent continuations; neither arm is treated as dead. Scratch registers above the CALL base do not keep their prior values or truth facts. The native iterator and latch are not changed.

| Case and scope | Baseline | Candidate |
| --- | ---: | ---: |
| `dead_code`, `O1g1+x6+o4` | Mismatch | Pass |
| `captured_args`, `strings`, `O1g1+x6+o4` | 0/2 | 0/2 |
| Eight previously passing `O0g1+x7+o1` controls | [8/8](strings-terminal-pack-after.json) | [8/8](optimized-reader-controls.json) |

That is **8/11 → 9/11** across the two focused stock commands, not the complete Nightmare score. The two unresolved cases have unchanged verdicts. The `+o4` profile belongs to Nightmare; the separate Obfuscated tier was not run. Rosetta sources, cases, profiles, adapter, limits and scoring were unchanged.

Build and 121 focused tests passed. The new positive proof failed on the baseline decoder; the four new controls retain distinct readers, constants, bypass destinations, and return arities. Native execution of the emitted minimal case observes the same three callback effects in order, with or without the first-entry dispatch.

The experimental broader `module_cycle` changes are not included and that case is not counted as recovered.
