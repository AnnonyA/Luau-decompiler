# Roblox library corpus

Pinned open-source corpus separate from Rosetta: all tracked Luau/Lua under Rodux
`src/`, all tracked Luau/Lua in Knit (including its test/example scripts),
all Promise `lib/`, GoodSignal `src/`, Sift `src/`, Fusion `src/`, Roact `src/`, and selected RbxUtil
modules including Comm, Signal and Option. The Action compiles every selected
file at O0/O1/O2 × g1/g2, saves its exact bytecode and SHA-256, decompiles
with LUVEX, and recompiles with the same compiler/profile. The workflow does
not run Obfuscated or modify Rosetta.

## What each number means

- **Round trips**: original compiled, LUVEX produced source without errors,
  and recompiled source compiled. This is not a behavioral pass.
- **Observed matches**: a module was loaded by a matching behavioral scenario.
  Every scenario executes the original and rebuilt bytecodes in fresh instances
  of the pinned official Luau VM. The same compatibility host supplies module
  loading, a deterministic scheduler and Roblox event/instance shims. The
  report keeps both traces, arity including nil, and module coverage. A module
  loaded by a passing scenario is not proof that each path is equivalent.
- **Source similarity**: per-file ordered token spelling match (twice the exact longest common token subsequence divided by the sum of token counts) using the pinned
  Luau lexer, ignoring whitespace and comments. Shape is measured separately
  with identifiers and simple literals normalized; neither is Rosetta's
  score. The report includes exact token matches and averages only successful
  round trips. Optimization can erase source distinctions entirely. With this
  pinned compiler at O2g2, `return 7`, `return 1 + 6`, and
  `local unused = 2; return 7` produce identical bytes. No engine can recover
  all three different token streams from those bytes alone.
- The lightweight host is **not Roblox Studio**. Replication, scheduling
  delays, physics, rendering and other engine-dependent behavior are outside
  the scope of these assertions. Nine upstream Rodux specs also execute under a small adapter that implements
  only the matchers they use. The two upstream Knit play scripts execute in
  the simulated server/client realms with real Comm and Promise. Fusion covers
  dynamic dependencies, observer callbacks, keyed updates, equality metamethods,
  formatter return arity, property evaluation order, and nested cleanup. Roact
  exercises table and updater state changes through its reference renderer.
  Sift exercises default/NaN depth, nested table identity, reduction feedback,
  and the comparator call sequence. Rendering and engine timing remain out of
  scope. RbxUtil Component exercises tagged construction,
  start and stop using deterministic CollectionService and Instance shims.
  Any pinned runtime-only dependency (for example Symbol for Component) is loaded
  from identical upstream bytecode on both sides and kept in a separate report
  inventory, not counted as an engine round trip or source similarity sample.
  This is not a full TestEZ or Studio run. Other
  specs are round-tripped only; some files have no runtime coverage at all.

## Run

Use GitHub Actions **Roblox library corpus**, or point the driver to a native
host and compiler built with the commands in the workflow:

```sh
npm ci && npm run build
python3 benchmarks/roblox-corpus/run.py \
  --upstream tmp/roblox-upstream --compiler tmp/roblox-luau/luau-compile \
  --host tmp/roblox-corpus-host --output tmp/roblox-roundtrip
```

The Action gates on `scenarios` by default and uploads the failure ledger even
when the gate fails. The command-line default `audit` is for local triage.
`--tier roundtrip` fails on an incomplete syntactic round trip.
`--tier scenarios` also requires every registered behavioral scenario to match.
Use `--profiles O2g2` for fast reproduction, and use all six profiles to publish
results. Keep `results.json` and the failing original `.luac`, then reduce the
engine bug rather than modifying the upstream source. Original upstream files
retain their respective projects' licenses and can be checked out from
`corpus.json`; the driver records their checksums and copies tracked top-level
license and notice files into each report artifact.

To compare an engine revision against a baseline without changing the benchmark,
run both with the same harness and use:

```sh
python3 benchmarks/roblox-corpus/compare.py before/results.json after/results.json \
  --min-source 90
```

The comparator refuses different source or input-bytecode hashes, missing
profiles, different harnesses, or different original traces. It reports
behavior regressions separately from similarity changes and can also require
`--no-loss` on every file/profile.

### Extra upstream Promise constructor validation

After a frozen corpus run, replay seven unchanged upstream Promise spec
callbacks (constructor, resolve, reject, callback argument and error boundary
cases) from the original and rebuilt bytecode:

```sh
python3 benchmarks/roblox-corpus/validate_promise_constructor.py \
  --results /path/to/corpus-run/results.json \
  --compiler /path/to/the/same/luau-compile \
  --host /path/to/corpus-host
```

The runner checks both module bytecode hashes and the compiler digest against
the report, then compares the exact observations for both versions. It does
not change the frozen profiles, source score, or main scenario count. This
only covers the selected spec callbacks in the headless Roblox environment.

### Optional remote-module replays

The independent TypedRemote check compares the exact sealed original and
rebuilt bytes across all six profiles. It exercises server creation,
client-side lookup and class checks, and nil holes in mock calls and events.
The optional Net replay also checks prefix-separated cache identity, handler
cleanup, missing-child errors, and argument and result arity. Both are
headless mocks of Roblox interfaces, not networking or Studio tests. They
do not alter the frozen score or the 66 primary scenarios.

```sh
python3 benchmarks/roblox-corpus/validate_typed_remote.py --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

Use `--module net` with the same command to replay Net instead.

### Optional Comm middleware replay

This sealed-byte replay runs the pinned real Comm and Promise modules in
the headless mock on both sides. It checks nil-preserving open returns,
server denial, client rewrite order, and error identity. It also records
that the pinned Promise wrapper remains pending after inbound middleware
declines a result. This is an upstream behavior check, not a networking
test or a change to the frozen 66 scenarios.

```sh
python3 benchmarks/roblox-corpus/validate_comm_middleware.py --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

### Optional compiler-semantics replays

The Fusion debugger replay verifies inactive guards, provider lookup and
replacement order, error-object identity, and bare-return arity on the
original and rebuilt ExternalDebug module in all six profiles. The Fusion
For constructor replay observes field identity, allocation escape order,
cleanup, and the error path before the metatable is installed. The Roact
default-property cache replay checks that newly created and existing class
caches reach the same observable native call site. It also checks cached
nil and false, repeated failed lookups, exact thrown objects, and disposal.

Thirteen additional checks replay the original and rebuilt artifacts directly in
the pinned Luau VM. They cover Rodux assertion lookup order and constructor
capture/return arity, Fusion scalar choices and equality metamethods, RbxUtil
Option identity, Sift relative indexes and vararg-list iteration, and the
function names that GoodSignal and Roact expose to `debug.info`. The
Roact keyed-record replay also checks nil-key failures before subsequent
lookups, colliding keys, and the exact error object. The Sift update replay
compares readers, callbacks and setters on test proxies, including nil
values, exact exception identity and branch order. These
are separate from the 66 frozen benchmark scenarios.

```sh
python3 benchmarks/roblox-corpus/validate_compiler_semantics.py \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

The validator checks the original and rebuilt bytecode digests, requires every
pinned profile, and compares both stdout and stderr. Use `--case` to select
one or more checks. Results describe the observed paths only and do not
change the source-similarity score.

### Optional upstream Sift spec suite

This independent runner executes all 91 upstream Sift spec modules pinned in
the corpus. Each profile runs 213 cases and 737 assertions on both original
and rebuilt bytecode, using the exact bytecode digests and a small TestEZ
adapter for the matchers these specs use. Reports include trace hashes and
the loaded module count. This does not modify the 66 frozen scenarios or
the similarity metric.

```sh
python3 benchmarks/roblox-corpus/validate_sift_specs.py \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

Add `--save-traces DIRECTORY` to retain both versions' stdout and stderr for
every profile. The harness checks all 193 Sift artifact pairs per profile,
including modules that are not loaded by these specs.

### Optional selected upstream Roact specs

Replay 39 pinned Roact spec modules, covering the component lifecycle,
bindings, refs, elements, signals, context, and reconciler utilities. Per
profile, 199 cases and 464 assertions run; six cases are skipped by the
upstream specs and are reported separately. The validator preserves both raw trace hashes
and only ignores recompiled line positions in two source-trace observations.
It compares function names, frame order, assertion values, and all other
observations and stderr.

```sh
python3 benchmarks/roblox-corpus/validate_roact_specs.py \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

Use `--save-traces DIRECTORY` for the unmodified traces. This is a headless
subset. The renderer, SingleEventManager, and default Instance property
suites need Studio behaviors this host does not implement. This is not a
claim about the full Roact suite or Roblox Studio behavior,
and does not affect frozen scoring.

### Optional selected upstream Fusion specs

Replay 11 pinned Fusion spec modules (287 cases per profile) with Fusion's
own TestEZ and test scheduler. Coverage includes graph invalidation and
observers, scopes, values, contextual state, the spring coefficient solver,
and dynamic graph regressions. Each profile runs four combinations: original
and rebuilt production bytecode crossed with original and rebuilt spec
bytecode. All four must emit identical case and module-coverage traces, with
zero failures or skips. TestEZ and the scheduler stay original in every lane.

```sh
python3 benchmarks/roblox-corpus/validate_fusion_specs.py \
  --results RESULTS.json --upstream PINNED_FUSION_CHECKOUT \
  --compiler LUAU_COMPILE --host CORPUS_HOST --engine BUILT_LUVEX
```

Add `--save-traces DIRECTORY` to retain raw stdout and stderr. Only the locked
headless subset is covered; Instance-dependent specs and upstream cases that
don't pass in the pinned CLI environment are not included. This doesn't
change the frozen profile inventory, the 66 scored scenarios, or similarity.

### Optional selected upstream RbxUtil tests

Replay the pinned Option, Signal, Symbol and Trove tests via RbxUtil's
unmodified runner: 81 cases per profile. Each profile crosses original and
rebuilt production bytecode with original and rebuilt test modules. The
mocked heartbeat and Instance tree cover only the operations these suites
exercise; they do not establish Roblox Studio or scheduler equivalence.
The replay also checks the two scheduled Trove errors in order, ignoring
just the recompiled spec line coordinates in those error messages.

```sh
python3 benchmarks/roblox-corpus/validate_rbxutil_tests.py \
  --results RESULTS.json --upstream PINNED_RBXUTIL_CHECKOUT \
  --compiler LUAU_COMPILE --host CORPUS_HOST --engine BUILT_LUVEX
```

Use `--save-traces DIRECTORY` to keep raw harness stdout and stderr. The
optional checks leave the frozen scoring inputs and scenarios unchanged.

### Optional upstream Roact event and default-value specs

Replay two more Roact modules: SingleEventManager and
getDefaultInstanceProperty. All six profiles run 16 cases and 27 assertions
against the original and rebuilt bytecode. The fixture models just the named
property, primitive default values and per-listener coroutine isolation
these headless specs need; it is not a Roblox Studio scheduler or renderer.

```sh
python3 benchmarks/roblox-corpus/validate_roact_events.py \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

There is no line masking in this replay. Add `--save-traces DIRECTORY` to
retain original and rebuilt stdout and stderr. Together with the 39-module
suite above, this covers 41 Roact spec modules in the pinned inventory,
outside the frozen score.

Run the renderer separately with `--suite renderer`. This replays the
remaining pinned RobloxRenderer spec module: 34 cases and 136 assertions
per profile. It models the small Instance tree, defaults, UDim2 value
equality, and events used by these specs, without a live renderer. The
same cases and raw traces must match across both bytecodes.

Across these three replays, all 42 pinned Roact spec modules load.
There are 249 passing cases and 627 assertions per profile, with six
upstream skips reported separately. The original 39-module and two-module
replays are unchanged and this optional coverage does not change scoring.

### Optional server Comm middleware matrix

Run the pinned server module with no middleware, inbound only, outbound
only, and both. The independent traces verify flag and middleware order,
raw callback identity, open argument and return packs with nil, early
denial, and exception identity. RemoteFunction behavior is exercised in the
headless host, not over a Roblox connection.

```sh
python3 benchmarks/roblox-corpus/validate_comm_middleware.py --server-matrix \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

Append `--check-callsites` to the renderer replay to verify that the event
and property-change routes allocate their manager from the same native
call site. It also verifies that the event listener, property listener, and
parent cleanup complete unchanged. This separate observer does not count
as an upstream renderer test and does not change the corpus score.

### Optional Fusion animation restart replay

Compare the sealed Spring and Tween modules under a deterministic clock
and a linear easing stub. The replay exercises parameter-only, goal, and
type changes, then compares value progression, cleanup, and identity of
the timer restart sites. It also checks one Tween pause site for elapsed
duration, matching endpoints, and a type change. This does not simulate Roblox rendering or alter
the frozen corpus.

```sh
python3 benchmarks/roblox-corpus/validate_fusion_animation.py \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

Add `--check-component-site` to the renderer replay for the real
`Component:setState` lifecycle. A component mounted and updated through
Roact must call derived-state calculation from the same native site
during both deferred phases, and must preserve the render/update trace.

### Optional Promise empty-resolution replay

Add `--empty-route-sites` to `validate_promise_constructor.py` to compare
the two native early-resolution routes of `Promise._all`. The fixture
checks that an empty input and a zero requested count call the same
resolver site, resolve separate empty tables, and leave a nonempty
resolution unchanged. This supplements the seven upstream constructor
specs without changing the frozen corpus.

### Optional Comm BuildObject replay

Use `--build-object-sites` to run the real `ClientComm:BuildObject` over
mock reliable and unreliable events and an unrelated child. The replay
checks that both events use one original `GetSignal` call site, the
receivers and middleware arguments retain identity, and the order of the
type checks and name reads is preserved. It is independent of the scored
corpus and does not simulate a live Roblox connection.

```sh
python3 benchmarks/roblox-corpus/validate_comm_middleware.py --build-object-sites \
  --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

### Optional Spring NaN motion replay

Add `--nan-motion` to `validate_fusion_animation.py` to test the two
numeric failure routes of the real Spring evaluator. The replay injects
numeric boundary states in a deterministic, headless clock. It compares
the warning call site, snapped final value, zeroed velocity, and cleanup,
and does not change the scored corpus.

### Optional Roact state and props update replay

Add `--check-update-site` to the renderer replay to exercise
`Component:__update` with an idle state change and then a props change.
Both updates must use the same original derivation site and keep their
render sequence, state and props values, and unmount cleanup. This is an
independent headless witness and does not change the scored corpus.

```sh
python3 benchmarks/roblox-corpus/validate_roact_events.py --suite renderer \
  --check-update-site --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

### Optional Roact setState continuation replay

Use `--check-setstate-joins` in the renderer replay to compare native
`setState` continuations after a diagnostic returns, throws, or reaches
a genuine unmount return. A second witness exercises function, table,
and invalid updater values, checks the shared continuation and the
original nil value, and verifies unchanged render and cleanup behavior.
The diagnostic is intercepted only inside the sealed headless replay.

```sh
python3 benchmarks/roblox-corpus/validate_roact_events.py --suite renderer \
  --check-setstate-joins --results RESULTS.json --compiler LUAU_COMPILE --host CORPUS_HOST
```

### Optional upstream Promise 4.0.0 spec replay

Run the complete pinned upstream Promise spec registration against the same
sealed compiled assets as the corpus report, without changing source scoring:

```sh
python3 benchmarks/roblox-corpus/validate_promise_specs.py \
  --results path/to/results.json --compiler path/to/luau-compile \
  --host path/to/corpus-host
```

The runner checks the original and rebuilt production and spec modules
independently in all four combinations for each of the six compiler profiles.
The deterministic headless adapter exercises native Luau coroutines,
BindableEvent waits and TestEZ assertions; it is not Roblox Studio.
**104 upstream specs and 387 assertions pass per profile** in all four
combinations. One upstream skip is respected. Four specs fail even with the
original bytecode on this host: the resolve-chain stack trace, cancellation
that resumes a dead coroutine, and the non-array inputs to `all` and `race`.
These four are reported as baseline failures, never counted as passes.
Only their filename/line prefix and the number of assertions reached before
failure may differ; a changed reason, an additional failure, or changed
passing observations fails the replay. Use `--save-traces new-dir` to retain
the raw and unnormalized output of all 24 runs.

### Optional upstream RbxUtil Component spec replay

Use the same sealed module and spec bytecode in all four original/rebuilt
combinations, in a native Luau host with deterministic time and collection
tags. This is an additional replay, not a change to the scored harness:

```sh
python3 benchmarks/roblox-corpus/validate_component_specs.py \
  --results path/to/results.json --upstream path/to/upstream/rbxutil \
  --compiler path/to/luau-compile --host path/to/corpus-host
```

All **nine pinned upstream Component specs** pass per profile. The suite
covers extension gates, tag and ancestry transitions, component links,
heartbeat/step delivery, yielding construction, and `WaitForInstance`.
The script rejects changed pass totals, coverage, traces, or unsealed
inputs. Studio networking, client rendering, and wall-clock behavior
are outside the deterministic server-side replay.

### Optional upstream RbxUtil TableUtil spec replay

Use the Component command above with `--suite table-util` to replay all
**40 pinned upstream TableUtil specs per compiler profile** in the same four
production/spec bytecode combinations. The native host supplies a
deterministic RNG and a limited JSON adapter for string-to-string objects.
It does not assert general compatibility with Roblox's full HttpService JSON
implementation. The suite also covers copies, reconciliation, random selection and
selection helpers, map/reduce, zip, and locked tables. This is not scored.

### Independent Promise aggregate diagnostics

The corpus workflow compares the actual errors from pinned Promise
`all` and `race` in all six profiles, using the exact original and rebuilt
production bytecode. The replay checks non-array Promise objects, bad
elements and non-tables, plus valid aggregation and a race result with
trailing nil values. It compares the full diagnostic payload after the
caller-location prefix, and saves a report-linked receipt with the traces.

Two of the pinned upstream cases expect a truthy `pcall` result while
also expecting a thrown non-Promise diagnostic. The separate replay
requires the native `false, diagnostic` outcome instead. It does not
modify upstream specs, reclassify their failures, or change corpus scores.

```sh
python3 benchmarks/roblox-corpus/validate_promise_aggregate_errors.py \
  --results path/to/results.json --compiler path/to/luau-compile \
  --host path/to/corpus-host --save-traces path/to/new-trace-directory
```

### Optional React Luau signal replay

The scenarios workflow also fetches one SHA-256-checked [React Luau signal module](https://github.com/Roblox/react-luau/blob/b658f53426892ea4e86ac16a0d368f966703590b/modules/react/src/createSignal.roblox.lua).
It recompiles the original and LUVEX output on all six profiles and runs them
in fresh headless environments with the feature flag both off and on. The
replay checks baseline disconnect, the upstream 20/70 listener counts,
reentrant subscription, nil-bearing argument packs, and error-object identity
after the pending subscriber queue is restored. Traces and a hash receipt are
attached separately. This is coverage of that module, not of the full React
renderer, and does not change the 2,358 scored profiles or the 66 scored traces.
