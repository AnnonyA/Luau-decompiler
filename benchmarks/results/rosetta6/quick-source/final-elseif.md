# Rosetta 6 Quick: present the final alternate chain as elseif

- Pinned main: `4b9b8667b7be349a911aa35ec10b2e0c89e34f97`.
- Previous validated draft head: `ff0af8262dc7b83894965040f89d3136612b05c0`.
- Code: `0e8138ee1165774444c662098c928d37e62602b2`.
- Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Quick `288340af7fce3175` (211 programs × 6 pinned profiles), Luau 0.747, Node 22.23.5. No Obfuscated.

| Comparison | Official similarity | Same passing profiles | Behavior |
| --- | ---: | ---: | ---: |
| Prior head → candidate | 81.53269574% → 81.55434723% | 81.54224406% → 81.55434723% (1,263) | 1,264/1,264 → 1,263/1,263 |

Changed output: 396 profiles across 76 programs. The same 1,237 common profiles retained exact call traces; there are no engine regressions. The only missing eligible row is original `seed24713/O2g2` hitting the stock memory cap. All six frozen bytecodes for that program yield byte-identical source and compiled rebuilds in both engines. It is not counted as a gain or loss in the paired similarity.

Early AST cleanup already recognizes `elseif`, but some later passes create new alternates that contain nothing except an `if`. The final printer now emits those as a single ladder. An alternate with a declaration, another preceding statement, or trailing work is left untouched. The printed ladder evaluates the same conditions only when their edge is taken, retains each branch body in its own block, and doesn't move bindings, calls, or returns. This changes printer presentation only, not closure identity, register reconstruction, call boundary classification, or general AST cleanup.

In addition to unchanged-input Quick, six direct native round trips on three frozen generated programs match the original observation and both rebuilt observations. Six independent native printer controls exercise an early successful guard, a late successful guard, fallback, an exception from a guard, distinct escaping closure objects with mutable cells, and a nil hole in a multiple return. The raw AST test checks the emitted chain and refuses both preceding locals and trailing work. The focused suite passed 144 tests across five files.

- [Official Quick report](final-elseif-official.json), [paired report](final-elseif-paired.json) and [gallery](final-elseif-gallery.json).
- [Complete exact-byte observations](final-elseif-exact.txt) and [authored printer controls](final-elseif-author-exact.txt) ([baseline](final-elseif-author-before.luau), [candidate](final-elseif-author-after.luau)).

Reproduce with the pinned Rosetta release build and a Node 22 LUVEX checkout:
```sh
ANNONYA_DIR=/path/to/built-luvex target/release/rosetta bench --tier quick --decompiler 'luvex=./adapters/annonya.sh {}' --gallery --out /tmp/luvex-quick
```
The archived run used the unchanged harness and scorer with exact-output replay indexed by frozen bytecode SHA-256 and fallback to the stock LUVEX adapter. The original text is only used as the stock comparison reference, never as an emission input.
