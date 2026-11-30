# Dual-entry loop in nasty1697

Rosetta 5 Hard Quick, `nasty1697/O2g2+x5`. Both decompiler revisions consumed the same 115,237 bytes from the [original Actions artifact](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46435338229/artifacts/15387384146). The bytecode filename is its SHA-256. Only the recovered source was recompiled, using profile `O2g2`.

| Observation | Original VM | LUVEX at `1235aa4` | Fixed LUVEX |
| --- | ---: | ---: | ---: |
| Output events | 115 | 114 | 115 |
| Occurrences of `L64` | 2 | 1 | 2 |
| Counter at `L69` | 2 | 1 | 2 |
| Traced calls | 158 | 158 | 158 |
| Ending | Returned | Returned | Returned |

Event 72 is the first divergence. The original prints `L64` a second time with the arguments `nil "s"`. The base proceeds to `L69` immediately. The fixed result matches all 115 events, every traced call in order, the ending and the empty state delta.

| Saved observation | Original / fixed SHA-256 | Base SHA-256 |
| --- | --- | --- |
| CLI output, including ending and call count | `de66d518f2254c83db274f675bc53e3842f5b85e78361c17638e6e2b17c8e76b` | `79f54ef2615dd5a94cc8d0e8de2b6c9d09ab59b2edf6f8085e9a9fe5b3c48d99` |
| JSON, including all ordered calls and state | `b023c92b641842f6a440eae669d348ca95cefa4f7d6a46423106ec8f7511de77` | `8fa6b02a03bf8e92e59762be450d8bc4a7163aba583063a5179fa4d037763101` |

The three `.trace` files are verbatim CLI output. The corresponding JSON files also record the `calls.first`, `calls.count` and `calls.hash` fields of the unmodified Rosetta `luau::run` observation. Rosetta retained all 158 calls. [Rosetta revision used for replay](https://github.com/Scrensayol/rosetta/blob/5806735e41e6ecfe236991bc06bffabb35459dd7/src/luau.rs)

## Cause

In prototype 67 one external edge reaches the counter increment (original PC 7274) directly. Another enters the comparison at original PC 7272, after loading the bound at PC 7270. The body ends with a `JUMPBACK` at original PC 1353 that revisits this comparison. Neither entry dominated the cyclic component. The base structurer emitted the body once and left an empty conditional where the backedge belonged.

Splitting only the checked external entry gives it a private copy of the initial comparison. The body now dominates the remaining cycle. Returning from the body still uses the original latch. The direct entry executes the body even when the initial check would fail. The split preserves the jump opcode on each external edge and retains an interrupting adapter on the same outcome of each test. Existing instruction PCs are stable across the split.

The rewrite was implemented independently. Tovek's loop-tail regression and the official Luau VM informed the distinction between an exit and a continuation and the treatment of interrupting jumps. [Tovek regression](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/tests/loop_return_skips_loop_tail.rs) · [Luau VM](https://github.com/luau-lang/luau/blob/c87565b8b0db5d5d5bfd2b8b00ad6573e5d06d9f/VM/src/lvmexecute.cpp)

## Replay the artifact

From the fixed checkout, use a Rosetta 5 executable on PATH. Set `BASE_CLI` to the absolute path of `dist/cli.js` built in a separate checkout of `1235aa4147daee20eedacbe78c757c9bc7f2ecab`.

```sh
set -eu
npm run build
fixture="$PWD/tests/fixtures/dual-entry-loop"
digest=3ce75be0ac9aa7a7ea25524aad10f56c5ff7500004f1fc9f41d132330e99b73e
input="$fixture/$digest.luauc"
work=$(mktemp -d)
printf '%s  %s\n' "$digest" "$input" | sha256sum -c -
rosetta run "$input" > "$work/original.trace"
node "$BASE_CLI" decompile "$input" > "$work/before.luau"
node dist/cli.js decompile "$input" > "$work/after.luau"
for revision in before after
do
  rosetta compile "$work/$revision.luau" --profile O2g2 -o "$work/$revision.luauc"
  rosetta run "$work/$revision.luauc" > "$work/$revision.trace"
  cmp "$work/$revision.trace" "$fixture/$revision.trace"
done
cmp "$work/original.trace" "$fixture/original.trace"
cmp "$work/original.trace" "$work/after.trace"
```

## Minimal regression and zero-iteration control

`generate.mjs` assembles `dual-entry.luauc`. Its function increments a counter and returns the counter and a trailing nil. For a bound of 2, the native regression executes these four calls and recompiles the recovered source at O0, O1 and O2.

| Start | Direct path | Checked path |
| --- | --- | --- |
| 0 | `2, nil` (two iterations) | `2, nil` (two iterations) |
| 2 | `3, nil` (one iteration) | `2, nil` (zero iterations) |

The CFG tests also check the position of each interrupting transfer. The checked route takes `JUMPX` at PC 2 before the initial test. Each executed body takes `JUMPBACK` at PC 5. Only a successful test takes the continuing `JUMPX` from PC 8. A failing initial test exits directly.
