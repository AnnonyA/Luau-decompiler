# Rosetta 6 Nightmare: Debug Names, copied entries

This is a focused behavioral check, not a Nightmare score. No runner, profile,
case, limit, comparator, or score was modified. The separate Obfuscated tier was
not run.

- Base engine: `5d231de072c42af22e338cf832eadac30b780bd0`
- Numeric callback-fill commit: `8c1349aabe3cf24ecfebe7bbd2d29f1573f73ce8`
- Peeled ordered-pretest commit: `0e95a378e54b01b281b1e63e67bd74526583a173` (tree `7b73d0160285123f5c15acee2c23a33f4798fab0`)
- Rosetta 6: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Luau 0.747.
- Profile: `O2g2+x7+o4`.

| Frozen bytecode / SHA-256 | Base | First change only | Both changes |
| --- | --- | --- | --- |
| `debug_names` / `be611e39f68bbfaac038b5a24e9150580917b5666765409bf18752e6b0bf225e` | 0/1 output lines, nil record | One line, `8.94427190999916` vs `10` | **Pass twice**, `10` and same final state |
| `control_flow` / `7b74ccf784ea82b043533e197eed0f3270217c4a79d269c073a8ded533bfc51d` | 0/6 and VM error | 0/6, still mismatch | 0/6, still mismatch |

The two cases move **0/2 to 1/2** together. The same 28 control cases pass
before and after (24 profile controls plus nasty1997, Coroutine Edges,
Iterators, and Nested Inlining). The first change retains the callback,
arguments, effects and register state when both paths reach the same join.
The second retains both comparisons and both exits; only the duplicated entry
selector is redirected. Its negative test uses a different first threshold
and checks the resulting distinct behavior with the native VM.

The project build passed. The serial default suite reported 4618 passed, 38 skipped and 0 failures in 562 files. The focused native-VM suite passed 302 tests.

The [raw stock summaries](verified-debug-names-o2-checks.json) include the
paired run, the retry and all control groups. To reproduce, use stock
`rosetta check --profiles O2g2+x7+o4` on `cases/debug_names.luau` and
`cases/control_flow.luau` with both LUVEX builds and the stock adapter. The
adapter wrapper in this measurement only read the input and used `sha256sum`
and `cmp` to assert the frozen bytes before invoking the stock adapter.
The initial paired controls and the narrower candidate used separate, serial
runs. Source was not given to the decompiler.

**Open:** the first result in Control Flow exposes an independent lost
`n` field before an open vararg return (proto 9); preserving it in a
diagnostic restores control flow to the dispatcher, not expected stdout.
The large dispatcher (proto 4) is the next distinct reconstruction target.
