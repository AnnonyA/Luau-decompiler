# Eight further paired Gauntlet serial controls

Original official engine b7f2c4f4e4939221ada22e227780e1776b082252 vs 404ce4eb53ad13dc142babb16f4e651ae64c20c8. Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac, nasty grammar and one seed/profile per process. Local Node 24.22.3, unchanged adapter and limits. All eight profiles pass in both engines and paired inputs compare byte for byte. This is not a performance comparison.

Ledger includes 35 of 49 timeout rows from official Gauntlet: 32 serial pass/pass, 3 mismatch/mismatch. The corresponding comparison engine is labelled per row. 14 rows lack an exact stock pair in this inventory. No full tier was run, and the historical CI job does not retain bytecode hashes per case.
