# Nightmare: serial replays of nine former Mutants passes

These are the nine Mutants case/profile rows that passed in hosted run 47746108075 and were marked `timeout` in hosted run 48222859033. All seven source programs come from Pathfinding. Run the locked stock Rosetta mutation pool (1,000 mutants, seed 1, pool `1ae70a5a`, mutator m1) and confirm each selected source header matches the report's origin and ordered mutation description. Then use stock Rosetta `check`, one profile at a time, with the unchanged adapter. The adapter is wrapped only to copy the bytes it receives before execution.

- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`.
- Baseline engine: `b7f2c4f4e4939221ada22e227780e1776b082252`.
- Candidate engine: `dd982b2b43208515c9262e3c8ff825b6b238aa72`.
- Stock profiles, options and deadlines were unchanged. The hosted jobs used nine workers; these matched pairs were measured serially locally on Node v24.22.3.
- `results.json` lists byte hashes verified equal in each local pair and their round-trip verdicts. The old hosted input blobs were not retained. A passing replay neither proves the hosted failure mechanism nor changes the official score. CPU time is process CPU time, not end-to-end elapsed time.
