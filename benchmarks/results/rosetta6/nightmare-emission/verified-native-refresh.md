# Nightmare: preserve numeric reader entries and exact loop refreshes

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Engine baseline `0b38aec7f2f724741023ad91af79bdfdfd69ba99`. Both engines ran the stock adapter only after a byte-for-byte check against the frozen original. Rosetta, its cases, settings, limits, profiles and scoring were unchanged.

`dead_code/O2g2+x7+o4`, frozen SHA-256 `0ce5c5fceeef45b228b9386d7032feba8582b5fb301754c9cd0eec3cde88551e`: **mismatch → pass**. The original engine printed zero lines. The candidate prints `alive` and returns normally. Reader-only diagnostics still mismatched: the virtual dispatcher assigned `print` to a slot, then an outer backedge incorrectly ran a different inner-loop exit and cleared it.

The entry proof retains the native iterator and checks exact effects and continuations before sharing copied setup. A first-trip truth test on a loop control slot is only bypassed when successful `FORNPREP` already guarantees its numeric value and the edge targets the native loop body directly. The refresh proof retargets a native backedge only when its original record lookup and move match the inner latch suffix word-for-word. The original state write and polling opcode remain; the latch's own store is not repeated.

| Cases | Baseline | Candidate |
| --- | ---: | ---: |
| `dead_code` and `numbers`, `O2g2+x7+o4` | 0/2 | [1/2](refresh-pair-o2.json) |
| `dead_code`, `captured_args` and `strings`, `O1g1+x6+o4` | 1/3 | [1/3](refresh-pair-o1.json) |
| Eight previously passing cases, `O0g1+x7+o1` | 8/8 | [8/8](refresh-pair-o0.json) |
| **Focused total** | **9/13** | **10/13** |

The separate Obfuscated tier was not run. This is not the full Nightmare result. `numbers/O2g2+x7+o4` still fails downstream after returning from its reader; the next step is to trace the reconstructed call frame, not change Rosetta.

The numeric fixture exercises a convertible bound, ordered callback effects and zero trips. Its controls keep a real parameter guard and distinct exhaustion work. The copied-refresh fixture checks that only the backedge displacement changes and rejects a different lookup operand or register copy. Running the isolated original and normalized fixture bytecode in native Luau yielded the same final result and stored position (`3, 3`). The build and 127 focused tests passed.
