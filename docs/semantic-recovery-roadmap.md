# Semantic recovery roadmap

The first target is **1,062/1,062 behavioral matches on Rosetta 5 Hard Quick**,
with no regressions on Quick. Source similarity, readability, and performance
come after behavioral fidelity; a similarity gain never justifies a behavior
change. This roadmap tracks known coverage rather than promising that every
Luau program can be reconstructed exactly. “Present” means tested within a
bounded class; “partial” means a broader case or verification gap remains.

## Recovery inventory

| # | Capability | Current coverage and next boundary |
|---|---|---|
| 1 | Boolean expression recovery | Present: boolean assignments/selects and logical returns. Retain NaN and truthiness behavior. |
| 2 | Redundant expression elimination | Partial: dead primitive results and local folding. No general common-subexpression elimination across possible effects. |
| 3 | CFG structuring | Partial: dominators, loops, layout recovery, and structured regions. Extend only with explicit region-entry and exit proofs. |
| 4 | Empty branch elimination | Partial: prunes proved constant paths. An empty arm does not make its condition or comparison effect-free. |
| 5 | Branch merging | Present for guarded equal arms and terminal guards. Check external entries, loop ownership, and PHI writes before widening. |
| 6 | Common tail recovery | Partial: bounded returning continuations. Extend shared postdominating tails without changing condition evaluation or incoming values. |
| 7 | SSA optimization | Partial: live PHIs and use information; value optimizations also run before SSA. Do not infer heap or environment state from SSA register identity. |
| 8 | PHI reconstruction | Present for supported joins. Extend only with complete predecessor coverage and loop/binding ownership. |
| 9 | Variable lifetime and scope | Partial: lexical ranges, binding analysis, stale-debug guards. Reduce overlapping generated locals without moving capture creation or closure boundaries. |
| 10 | Closure inlining | Partial: narrow proven native factory recovery and retained helper evidence. Do not inline when function identity, scope, or environment may be observed. |
| 11 | Function identity | Partial: owner-preserving lowering for supported closure sites, diagnostics otherwise. Validate same/different identities across repeated activations and environment changes. |
| 12 | Upvalue and capture recovery | Partial: distinguish value snapshots, reference cells, forwarded upvalues, and CLOSEUPVALS. Mixed open/closed joins are still a separate proof obligation. |
| 13 | Table constructors | Partial: tracks pending tables and template fields. Do not move writes across table observation, escaping, dynamic keys, or open SETLIST. |
| 14 | Object-oriented idioms | Partial: table/method idioms and normal `__index` behavior. Do not invent classes or change table/metatable lookups. |
| 15 | Constructors and `self` | Present for proven receiver/method patterns. Preserve receiver evaluation count; naming alone is not constructor evidence. |
| 16 | Semantic variable names | Present from debug, usage, and API evidence. Ambiguous identifier hints must not alter bindings. |
| 17 | Unused parameters | Partial: reconstructs declared parameter slots. Mark unused slots only when proved; do not erase arity, slots, or trusted names. |
| 18 | Roblox/vector constants | Partial: decodes vector constants and conditionally prints an equivalent constructor. Check native binding and VM configuration before claiming fidelity. |
| 19 | Type inference and recovery | Partial: contextual function/API and callback hints; raw type data is retained. Treat uncertain annotations as hints, never runtime facts. |
| 20 | Temporary elimination | Partial: guarded local folds; limit pressure remains. Preserve evaluation site, captured cells, and open packs. |
| 21 | Copy propagation and aliases | Partial: conservative moves/alias folding. Respect redefinitions, capture versions, and call result slots. |
| 22 | Dead code elimination | Present for proved unreachable regions and proved unused, pure results; unknown effects must be retained. |
| 23 | Constant folding and propagation | Present for modeled scalar facts; uncertain/metamethod-bearing expressions remain dynamic. |
| 24 | Side effects and purity | Partial: local motion barriers and effect tracking. Calls, table reads, or operators are not pure merely because their result is unused. |
| 25 | Escape analysis | Partial: targeted pending-constructor and use/effect tracking; no general interprocedural escape proof. |
| 26 | Multi-return and varargs | Present for modeled open/fixed packs. Retain trailing nils, argument order, and single-result fences. |
| 27 | Expression arity | Present at modeled calls, varargs, returns, and expression-list boundaries. Keep unknown packs conservative. |
| 28 | Short circuit | Present for proved branch/value shapes; retain false vs nil and condition effects. |
| 29 | Guard clauses and early returns | Present with scope checks; preserve which branch owns assignments and captured locals. |
| 30 | Loop reconstruction | Partial: numeric/generic/while/repeat with targeted copied-header recovery. Next: x5 loop tests, shared exits, and nested continuations. |
| 31 | String interpolation | Present for safe coercion and arity patterns; do not change tostring/metamethod timing. |
| 32 | Compound assignment | Present for simple identifiers; arbitrary receiver/key forms require a single-evaluation proof. |
| 33 | AST simplification | Present for bounded structural identities. Never canonicalize across call/result or metadata ownership boundaries. |
| 34 | Precedence and parentheses | Present; preserve parentheses that force one result even if they are redundant for precedence. |
| 35 | Source formatting | Partial: deterministic indentation and layout. More formatting belongs behind a parse/round-trip check. |
| 36 | Evaluation order | Partial verification: movement barriers and differential coverage exist; extend ordered traces for calls, lookups, and errors. |
| 37 | Metamethods | Partial verification: conservative folds and comparison handling exist. Expand observable metamethod order/count tests. |
| 38 | Semantic equivalence verification | Partial: VM differential tests and structural AST validation are not a universal equivalence proof. Compare exact original bytecode against rebuilt output for supported observations. |
| 39 | Differential testing and fuzzing | Present seeded O0/O1/O2 testing and reduction; broaden exact-bytecode, no-stdout/error, and identity coverage. Keep independent holdouts. |
| 40 | Bytecode and optimization compatibility | Partial: decode coverage includes versions 3–14 and type formats 1–3, with guards for experimental features. Verify version/VM pairing independently of parse acceptance. |

## Acceptance gates

1. Reproduce with repository-authored source or a minimal bytecode fixture.
   Cover both a valid rewrite and a nearby case that must not rewrite.
2. Exercise O0/O1/O2 where applicable. Compare ordered VM effects, values and
   their arity, errors, and observable function identity where relevant.
3. Check shared passes and call traces in the unchanged pinned Rosetta 5
   Hard Quick and Quick suites. Report complete raw counts separately from
   isolated timeout retries. Never alter fixtures or scoring to gain a pass.
4. Only after behavioral gates, assess similarity on cases both revisions
   pass, and measure runtime independently.

Primary code: `src/decode/`, `src/cfg/`, `src/ssa/`, `src/reconstruct/`,
`src/print/`. Semantic and structural cases live in `tests/` and the
differential harnesses in `scripts/`.

First investigations: bounded x5 loop/continuation recovery, generated local
pressure without a capture/arity regression, and isolated analysis of large
input timeouts. Keep readability-only transformations separate from these fixes.
