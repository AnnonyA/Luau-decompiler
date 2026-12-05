# Luau Decompiler

A static TypeScript decompiler that turns official Luau bytecode into readable
Luau source. It reconstructs program structure without executing the input.

**[Open LUVEX in your browser](https://annonya.github.io/Luau-decompiler/)** ·
[Usage guide](docs/usage.md) · [Version history](CHANGELOG.md)

**LUVEX** is the browser interface for this engine. The repository is
`Luau-decompiler`, the Node package is `luau-decompiler`, and the executable is
`luau-decompile`.

## What it does

- Reconstructs conditions, loops, methods, closures, tables and multiple returns.
- Recovers names and useful types from available evidence, including an offline
  Roblox API catalog.
- Provides source, disassembly and diagnostics through the browser, CLI, library
  and HTTP API.

In LUVEX, upload a bytecode file, paste Base64 or try the built-in example.
Processing runs in a cancellable browser worker; uploaded bytecode stays in your
browser. The current limits are **16 MiB** per input and **15 seconds** per run.

## Rosetta 6 results

### Latest Quick run

On the unmodified [Rosetta 6 suite](https://github.com/Scrensayol/rosetta/tree/cfbdabca80a74b7742aa39bd62483c5b6075c5ac),
LUVEX passed **1,261/1,261 eligible Quick profiles** with **82.67% source
similarity**. This project run measured engine
`a3d4bc1`
against suite `288340af7fce3175` on December 5, 2026. Rosetta excluded five
unusable originals. Exact call traces matched on 1,235 of the 1,261 passes.

On the same 1,261 passing profiles, similarity rose from 82.62962893613623% on
`9bbaeaa` to 82.66812361043164%, without a change in behavioral verdicts or
exact-call matches. These changes recover staged call arguments while
preserving evaluation order and multiple-return values, and simplify repeated
calls without changing captured function identity. This run measured Quick
only; no Rosetta 6 Obfuscated run was performed.

[Complete Quick report (JSON)](benchmarks/results/rosetta6/quick-inline-2026-12-05/quick.json) ·
[Reproduction and paired comparison](benchmarks/results/rosetta6/quick-inline-2026-12-05/README.md)

### Tier coverage

These are **complete receipts from different measured revisions**, not all reruns on the newest release. The pass denominator is eligible profiles. Source similarity is reported for profiles that round-trip, so it is not a pass rate; the small Nightmare pass subset is not representative of that tier. Malformed measures safe handling of invalid inputs. Obfuscated is not included.

| Tier | Eligible verdicts | Source similarity | Engine | Suite hash |
| --- | ---: | ---: | --- | --- |
| Quick | 1,261/1,261 | 82.67% | `a3d4bc1` | `288340af7fce3175` |
| Full | 12,663/12,663 | 77.37% | `4574842` | `3328141cff8517bf` |
| Hard Quick | 982/1,258 | 71.49% | `06d2f1a` | `12b2813055eeb19d` |
| Hard Full | 9,751/12,645 | 69.04% | `7f82ed5` | `450b0321fe6b3a77` |
| Observed | 1,264/1,264 | 81.79% | `b3e649b` | `43f81749323de55a` |
| Line Exact | 1,261/1,261 | 81.31% | `f73e703` | `4e9ce9c78d9daf78` |
| Nightmare | 3/740 | 59.47% | `b3e649b` | `32d8b442d145c0c7` |
| Malformed | 1,230/1,230 | — | `0544f1a` | `277deb8d2f9a7395` |
| Typed | 204/204 | 84.17% | `0544f1a` | `ffeee808b0a3ee0f` |
| Matrix | 954/954 | 79.78% | `b3e649b` | `251c7ebc53c8ca04` |
| Readable | 883/1,263 | 81.30% | `fc07ff5` | `7e0b90faff4eae4d` |

[All 11 raw reports and their provenance](benchmarks/results/rosetta6/tier-coverage-2026-12-05/README.md)

### Earlier Rosetta 6 runs

The official [Rosetta 6 suite](https://github.com/Scrensayol/rosetta/tree/cfbdabca80a74b7742aa39bd62483c5b6075c5ac)
measured engine [`4574842`](https://github.com/AnnonyA/Luau-decompiler/commit/45748423ee3521e26eb216f5c81e19a9c26469e7).
These are official verdicts on that exact engine, not comparisons with Rosetta 5.

| Tier | Official verdicts | Incorrect or rejected eligible cases | Unusable originals | Complete report |
| --- | ---: | ---: | ---: | --- |
| Quick | 1,263/1,263 (100%) | 0 | 3 | [GitHub Actions](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47254708037) |
| Full | 12,663/12,663 (100%) | 0 | 3 | [GitHub Actions](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47242965092) |

The measured engine tree was [merged to `main` as `65c3f5a`](https://github.com/AnnonyA/Luau-decompiler/commit/65c3f5a2e7715cc9d851461fcdef2d8f1c960614).

The official runner excludes originals it cannot execute. A separate local
Quick run on the same engine reported 1,262/1,263: the VM hit its memory limit
on a rebuilt stress case that passed on the GitHub runner. Neither the suite
nor the VM's memory limit was changed. See [PR #100](https://github.com/AnnonyA/Luau-decompiler/pull/100)
for the pinned reports and the local discrepancy.

Separate complete runs on `main` at `d282d96` measured
[Observed at 1,262/1,262](benchmarks/results/rosetta6/maintenance-d282d96/luvex-observed.json)
and [Malformed at 1,230/1,230](benchmarks/results/rosetta6/maintenance-d282d96/luvex-malformed.json).
Observed had four unusable originals and the separate exact-call metric was
1,236/1,262. Malformed measures completion without a crash or timeout on
invalid input, not semantic equivalence. See the
[reproduction details](benchmarks/results/rosetta6/maintenance-d282d96/README.md).

[Matrix reached 952/952](benchmarks/results/rosetta6/matrix-d282d96/luvex-matrix.json)
on the same engine, using Luau compilers 545, 609, 624, 663 and 701. Rosetta
excluded 308 originals; the separate exact-call metric was 931/952. See
[Matrix reproduction details](benchmarks/results/rosetta6/matrix-d282d96/README.md).

Rosetta 6 Obfuscated is outside the current benchmark scope.

## Rosetta 5 results

Official [Rosetta 5](https://github.com/Scrensayol/rosetta/tree/5806735e41e6ecfe236991bc06bffabb35459dd7)
runs use Luau 0.747 and the unmodified suites, profiles, and scoring. These
measurements are pinned to the **engine commit shown**, not to every revision
of `main` or to the browser deployment. An Actions job can complete without
all usable cases passing; the table uses the counts in each report.

| Tier | Behavioral pass | Similarity to source | Engine | Complete report |
| --- | ---: | ---: | --- | --- |
| Quick | **1,062/1,062 (100%)** | 81.14% | [`1b5658f`](https://github.com/AnnonyA/Luau-decompiler/commit/1b5658f9541ed5d81047d0de1486a6d42f947241) | [JSON](https://github.com/AnnonyA/Luau-decompiler/blob/34c7597f96411ee40720ee576a41c8f64e4a02c8/benchmarks/results/rosetta5-release/1b5658f/quick/luvex-quick.json) |
| Full | **12,462/12,462 (100%)** | 77.44% | [`1b5658f`](https://github.com/AnnonyA/Luau-decompiler/commit/1b5658f9541ed5d81047d0de1486a6d42f947241) | [JSON](https://github.com/AnnonyA/Luau-decompiler/blob/34c7597f96411ee40720ee576a41c8f64e4a02c8/benchmarks/results/rosetta5-release/1b5658f/full/luvex-full.json) |
| Hard Quick | **1,062/1,062 (100%)** | 77.72% | [`761776c`](https://github.com/AnnonyA/Luau-decompiler/commit/761776c7c79146f1b0a9b33ff1e0cd0c804aade7) | [JSON](benchmarks/results/rosetta5-hard-100/luvex-hard-quick.json) |
| Hard Full | **12,462/12,462 (100%)** | 74.94% | [`761776c`](https://github.com/AnnonyA/Luau-decompiler/commit/761776c7c79146f1b0a9b33ff1e0cd0c804aade7) | [JSON](benchmarks/results/rosetta5-hard-100/luvex-hard-full.json) |
| Obfuscated | **220/616 (35.71%)** | 58.08% | [`1b5658f`](https://github.com/AnnonyA/Luau-decompiler/commit/1b5658f9541ed5d81047d0de1486a6d42f947241) | [JSON](https://github.com/AnnonyA/Luau-decompiler/blob/7c5a4dd784e2874a77f60930e9b0f7bc648dd35e/benchmarks/results/rosetta5-release/1b5658f/obfuscated/luvex-obfuscated.json) |

Hard Quick and Hard Full passed every case on the same engine tree, with no
failures or timeouts. The Quick and Full rows are earlier complete runs;
the Obfuscated row is historical and was not rerun for this update.
See the [Hard run provenance and reproduction details](benchmarks/results/rosetta5-hard-100/README.md).

- **Behavior** compares the original with the recompiled decompiler output in
  the benchmark's execution environment. It is a finite-corpus result.
- **Similarity to source** compares normalized token sequences on behavioral
  passes only. It is separate from the pass rate and from name recovery.
  Compiler optimizations can discard source structure even when behavior is
  fully preserved.

**What's new in the engine:** recover split loop entry, latch and exit paths
without changing their guards or exits; preserve closure capture lifetimes and
export the final value of live captured cells; retain table constructor fields
and fixed arguments before open multi-result calls. Regression tests cover
different branch targets and operands, polling edges, closed captures,
evaluation order and return arity. The last Hard Full mismatch was a peeled
numeric guard that already reached the correct bound load.

[Earlier release verification for Quick, Full, Hard Quick and Obfuscated](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46520086037) ·
[Earlier Hard Full verification](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46511768630) ·
[Saved-byte Hard Full diagnostics](https://github.com/AnnonyA/Luau-decompiler/tree/1993eb82fd44f482c7827fd811dc7c4aa1e9372a/benchmarks/results/rosetta5-hard-full/1b5658f) ·
[Historical Rosetta 3 results](benchmarks/results/quick-source-round2-2026-11-27/README.md)

## Quick start

Requires **Node.js 20 or newer** and npm. CI checks Node 20 and 22.

```sh
git clone https://github.com/AnnonyA/Luau-decompiler.git
cd Luau-decompiler
npm ci
npm run build
```

## CLI

Run these commands from the checkout after building. Replace `chunk.luac` with
your bytecode file:

```sh
node dist/cli.js decompile chunk.luac > chunk.luau
node dist/cli.js disassemble chunk.luac
node dist/cli.js info chunk.luac
```

For a local HTTP API, run `node dist/cli.js serve 3000`.
[CLI options, HTTP requests and runtime context](docs/usage.md) are documented in
the usage guide.

## JavaScript / TypeScript

From the built checkout:

```js
import { readFileSync } from "node:fs";
import { decompile } from "./dist/index.js";

const result = decompile(readFileSync("chunk.luac"));
if (!result.ok) throw new Error(result.error);
console.log(result.source);
```

The result also includes diagnostics, disassembly and the bytecode profile.
See the [library guide](docs/usage.md#javascript--typescript) for options and
export formatting.

## Support and limits

Bytecode versions **3–9** have broad reconstruction support. Versions **10–14**
are experimental, with incomplete class and feedback support. Read the returned
diagnostics; compiler-erased names, comments and source structure may be
unrecoverable. [Detailed limitations](docs/usage.md#supported-inputs-and-limitations)

## Development

```sh
npm test
npm run typecheck
npm run build
```

[Development guide](docs/development.md): local LUVEX builds, browser checks,
architecture, semantic tests and contribution requirements.

## Documentation and history

| Guide | Contents |
| --- | --- |
| [Usage](docs/usage.md) | CLI, library, HTTP API, names, types and rewrite controls |
| [Development](docs/development.md) | Local demo, architecture, CI and test workflows |
| [Rosetta methodology](docs/benchmarks/rosetta.md) | Corpus pins, strict gates and reproduction |
| [Benchmark catalog](benchmarks/README.md) | Other corpora, runtime comparisons and reports |
| [Engineering notes](docs/references/rosetta-source-similarity-2026-11-27.md) | Reconstruction changes and remaining work |
| [Changelog](CHANGELOG.md) | Recorded package version and dated development milestones |

The package version is **0.2.0**. The changelog distinguishes package history
from releases and benchmark targets. License: **MIT**.
