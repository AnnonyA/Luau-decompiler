# Rosetta 4: indexed compound updates

Rosetta [ae7635c4](https://github.com/Scrensayol/rosetta/commit/ae7635c4e0e818d3cddd672c686dbacecbbeed64),
Luau 0.747, Node 24.22.3, default LUVEX options, baseline
[34a94f83](https://github.com/AnnonyA/Luau-decompiler/commit/34a94f83dd38725e735107162b9e0b24f051cb80).

## Paired results

| Rosetta 4 tier | Suite hash | Behavior and tracked calls, both builds | Source similarity, baseline → candidate | Token-size ratio, baseline → candidate |
| --- | --- | ---: | ---: | ---: |
| Quick | `f99045656e5f7f14` | 888/888 each | 79.2034% → **79.2371%** | 94.8665% → 94.7836% |
| Hard Quick | `820f50496ba24191` | 888/888 each | 77.8962% → **78.1541%** | 95.8250% → 95.7409% |

Every profile retained its pass and tracked-call status; there were no
refusals or compile failures. Debug name overlap is unchanged in both
matrices. The retained raw reports use the normal CLI; elapsed and CPU
times are not compared because the candidate ran alongside other tests.
Baseline receipts: [Quick](../rosetta4-numeric-loop-exit-2026-11-28/luvex-loop-fix-quick.json)
and [Hard Quick](../rosetta4-quick-source-2026-11-28/luvex-hard-base-hard-quick.json).

## Change and verification

An indexed store that reads the same base and key can use compound syntax
when both are stable lexical cells or equal scalar literals. A global
lookup, a repeated call or field read, or a captured cell that can change
is not treated as stable. An adjacent scratch base may be absorbed only
when it is private, has exactly the two reads in the update, and has
producer metadata without a debug declaration. The initializer remains
a single read before the key lookup and RHS. No general effectful value
is duplicated and no intervening statement is crossed.

The authored fixture in `tests/fixtures/indexed-updates/observations.luau`
observes the owner lookup, the indexed load, the RHS call and the indexed
store in order, plus an expanded assignment with a captured key mutated
by its RHS. The default and disabled temporary-folding paths have focused
tests. Both builds pass all six authored profiles per tier. Source similarity
on the authored probe improves from 78.43% to 80.96% on Quick profiles
and from 76.90% to 79.36% on Hard Quick profiles. The full local unit test
run passed 2,045 tests in 164 files. Rosetta's score measures token-shape similarity on behavior passes;
the token-size ratio is its separate geometric aggregate.

## Reproduce

Build the baseline and candidate independently with `npm ci && npm run build`.
Run the pinned Rosetta release executable, with `LUVEX` referring to the
absolute `dist/cli.js` path in the build to test:

```sh
for tier in quick hard-quick; do
  rosetta bench --tier "$tier" --decompiler "luvex=node $LUVEX decompile {}" --gallery --out ./out
done
rosetta check /absolute/path/to/tests/fixtures/indexed-updates/observations.luau \
  --decompiler "luvex=node $LUVEX decompile {}"
```
