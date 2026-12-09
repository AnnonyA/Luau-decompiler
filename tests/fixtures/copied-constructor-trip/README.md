Frozen Luau 0.747 bytecode from stock Rosetta Hard Full, revision `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, case `mut1-48/O2g2+x7`. SHA-256: `3620515ecffc411f0ec5228e4da523b882013d6787f8a3510565d4575feee0a5`.

The original prints 16 observations, ending with two `shadowed\t1` lines, before the native nil-table `insert` error. Previously the engine returned after 14. This test does not use the Rosetta source as an engine input.
