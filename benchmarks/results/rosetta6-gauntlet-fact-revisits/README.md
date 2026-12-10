# Serial Gauntlet regression controls

Base e2cb00474bf04743dd2e8495117249494d7f6727, candidate 67480fdf92142257d4bd397a6786cb0b09ca4947, Node 24.22.3, O0g1+x7+o1. Single CLI process per run, unprofiled A/B/B/A. TSV: seed, attempt, variant, elapsed/user/system seconds. Input bytes fixed within each pair and identical to new captures from stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac. Output equal after stripping only the timestamp header. Three stock verdicts, no changes to limits, adapter, or cases.

Elapsed medians: 25398 17.943→17.4265s; 25628 6.8235→6.2965s; 25788 7.1925→6.3545s (holdout). These are three control samples, not a full Nightmare result. Full prior test inventory 4,835 passed / 38 skipped, then 2 new directed join controls passed separately. Focused set 91/91. Full log SHA-256: 46873c82f237323afc0b829a9564d0fddee202a0eaf7595558a0b0737d326170.
