# Rosetta 6 Quick: inlining and source recovery

This repository-run report measures the published Rosetta 6 Quick tier without changing the cases, adapter, profiles, eligibility rules, or scoring. It is not an independent leaderboard submission. Obfuscated was not run for this update.

| Metric | Result |
| --- | --- |
| Source similarity | **82.66812361043164%** |
| Behavior | **1,261 / 1,261 eligible profiles** |
| Original inputs excluded by Rosetta | **5 of 1,266** |
| Exact call traces | **1,235 / 1,261 passing profiles** |
| Stable repeat output | **1,261 / 1,261 passing profiles** |
| Measured engine | `a3d4bc15d70b43ba0984759275cab67233fea2d1` |
| Measured engine tree | `12c999bd426588bb93664f3566dbc725bb06c50d` |
| Rosetta revision | `cfbdabca80a74b7742aa39bd62483c5b6075c5ac` |
| Quick suite hash | `288340af7fce3175` |

On the **same 1,261 passing profiles**, the previous local engine `9bbaeaaeeb66f7c32d99aaf37ec33e4edc525ba5` scored **82.62962893613623%**. The new engine scored **82.66812361043164%**, a gain of **0.03849467429541 percentage points**, with no comparable change in behavior, call traces, or repeat stability.

The eligibility changes came from the original VM input for `gauntlet/seed24713`. Both engines rendered the affected profiles byte for byte identically. An earlier rebuilt run for O0g1 reached the VM memory limit; the case became ineligible in this run, not fixed by this change. The previously eligible O1g1 and O2g2 profiles also became ineligible. The raw reports retain their original scores and eligibility.

The release consolidates verified improvements to guard/branch structure, reconstruction of inlined helper calls, temporary argument recovery, preserved open return packs, record expressions, and call fences for repeated calls to immutable functions. These results apply to Quick; other Rosetta 6 tiers have their own receipts and are not re-certified by this report.

## Artifacts

- [Unmodified Quick report](quick.json) and [failure gallery](quick.gallery.json)
- [Unmodified prior Quick report](quick-baseline.json)
- [Exact status comparison](paired-status.json) and [paired similarity](paired-similarity.json)
- [Selected runtime checks](selected-checks.json) and [compiler-level frame/identity checks](compiler-matrix.tsv)
- [SHA-256 checksums](SHA256SUMS)

The six profiles, in report order, are O0g1, O1g1, O2g1, O0g2, O1g2, and O2g2. The run used the stock AnnonyA adapter and release Rosetta CLI for the pinned revision. The raw report was captured on 2026-12-05 at 05:43 UTC. The [native project suite](native-tests.txt) passed all 4,205 tests on a test-only revision with the identical `src` tree. The benchmark still identifies the exact measured engine commit.
