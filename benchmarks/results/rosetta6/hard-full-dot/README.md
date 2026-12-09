# Rosetta 6 Hard Full: measurement log

Coordination: [issue #105](https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7536161424).

## Starting point

- Engine base: `2cb8070956b50a8c1bce8dcb13c6a17aa5fa07c4` (`main`).
- Rosetta checkout: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747; stock adapter and release runner.
- Hard Full profiles, in order: `O0g1+x7`, `O1g0+x2`, `O2g1+x4`, `O0g0+x1`, `O1g2+x6`, `O2g2+x7`.
- The [archived full receipt](../tier-coverage-2026-12-05/README.md) is for a different engine: `7f82ed5292bdaf423bd0b0af95eab163d2038f14`. Suite `450b0321fe6b3a77`: **9,751/12,645** eligible (77.11%), **69.04153268477666%** similarity to source, 21 unusable originals. This is historical evidence, not the current baseline or a new score.
- The archive shows the largest mismatch concentrations in generated code at x7 (649 O0, 624 O2) and x6 (575 O1). Separate correlated scratch-value branches from copied loop entries before attributing counts to a cause.

## Fresh baseline

Build the exact engine checkout with `npm ci && npm run build` and the pinned Rosetta checkout with `cargo build --release --locked`. From the root of the Rosetta checkout:

```sh
ANNONYA_DIR=/path/to/built/engine RAYON_NUM_THREADS=9 \
  target/release/rosetta bench --tier hard-full \
  --decompiler 'luvex=./adapters/annonya.sh {}' \
  --version 'luvex=2cb8070956b50a8c1bce8dcb13c6a17aa5fa07c4' \
  --gallery --out /path/to/results
```

The result from this fresh run is pending. The repository's default workflow pin is a different Rosetta generation; its success does not certify this run. A focused replay is diagnostic only. The final result must use the same commit for both metrics, with zero loss of eligible behavioral passes. No Nightmare, Obfuscated, benchmark edits, or merge.
