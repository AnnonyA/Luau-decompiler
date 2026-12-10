# Three new Gauntlet serial replays and accumulated coverage

Original official engine b7f2c4f4e4939221ada22e227780e1776b082252 vs 404ce4eb53ad13dc142babb16f4e651ae64c20c8. Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac, nasty grammar, one seed/profile per process. Local Node 24.22.3, unchanged adapter and limits. All three profiles pass in both engines; the paired inputs compare byte for byte. CPU ms differs from end-to-end time; no ABBA performance claim.

The working timeout inventory joins exactly 23 stock serial pairs to 49 timeout rows from official Gauntlet (20 pass/pass and 3 mismatch/mismatch), leaving 26 unmatched in this inventory. Comparisons in the cumulative file span different engine commits, labelled per row. This is a coverage ledger, not a score or evidence that the official run used the same exact bytes (per-case byte hashes were not retained for that CI run).
