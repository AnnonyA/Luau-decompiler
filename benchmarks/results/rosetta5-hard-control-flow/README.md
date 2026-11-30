# Rosetta 5 control_flow

The two primary inputs in `tests/fixtures/conditional-repeat-restarts` reproduce the failure in LUVEX PR #89 at `ef2a8bc4e0d52dfe432b857c6d8134c9434e623b`. Rosetta revision `5806735e41e6ecfe236991bc06bffabb35459dd7` compiled each once. Both engines received the saved bytes. The recovered text was compiled at the same optimization and debug levels with the transform disabled, then executed by Rosetta. [Original Rosetta case](https://github.com/Scrensayol/rosetta/blob/5806735e41e6ecfe236991bc06bffabb35459dd7/cases/control_flow.luau)

| Saved input | PR #89, firstPrimeAfter(7) | Fixed engine | Bytecode oracle |
| --- | ---: | ---: | ---: |
| O0g1+x5 | 9 | 11 | 11 |
| O2g2+x5 | nil | 11 | 11 |

In both profiles the first candidate increment and comparison were peeled out of the repeat. Their two successors entered the cycle at distinct blocks. The conditional restart reached a copy of the same prefix. The engine now proves equivalence of the instructions, operands and ordered successor blocks before restoring a single entry. The O0 break and exhaustion paths also had separate copies of the until test. They can share that test when the register, branch polarity and both destinations agree.

In O2, FORNPREP entered one copy of the divisor test and FORNLOOP targeted another. Live debug aliases included reserved words such as `while` and `or`. Trusting that table disabled the existing numeric-entry equivalence check. Reconstruction now rejects such a table for that prototype and applies the existing proof to the two body entries. Public decoding retains the supplied debug records.

Another twelve compilations per profile produced four distinct hashes each, including the primary inputs. All 24 replays differed from their own bytecode oracle on the PR base and matched it on the fixed engine. All eight distinct binaries, their SHA-256 sums, the original trace and the failing traces are in the fixture directory. The trace includes all printed rows, termination and traced calls.

## Replay the saved bytes

Build both decompiler checkouts with `npm ci && npm run build`. Build the pinned Rosetta with `cargo build --release --locked`, then run the following from the fixed decompiler checkout.

```sh
ROSETTA=/absolute/path/to/rosetta/target/release/rosetta \
  tests/fixtures/conditional-repeat-restarts/replay.sh \
  /absolute/path/to/pr89/dist/cli.js "$PWD/dist/cli.js"
```

The minimal CFG tests cover exact restart copies, a different arm, swapped arms and distinct exit values for both the repeat and the numeric loop. The authored `observations.luau` exercises captured cells across iterations, left-to-right call effects and an open return with interior and trailing nils. Its reconstructed and original traces match at O0, O1 and O2 with g1 and g2, and on the two saved x5 inputs. On the O0g1+x5 input, the base repeated the effect before the inner break and made 17 traced calls. The fixed engine reproduces the original 15 calls, closure values and return arity. The O2g2+x5 input already matched on the base and continues to match.

The CFG change was implemented independently in TypeScript. The reference points were Tovek's shared loop-return tests and the official VM's numeric-loop instructions. [Tovek](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/tests/loop_shared_return.rs) · [Luau VM](https://github.com/luau-lang/luau/blob/c87565b8b0db5d5d5bfd2b8b00ad6573e5d06d9f/VM/src/lvmexecute.cpp)

## Complete tiers

Rosetta 5 ran 177 programs at six profiles on engine `43f54512672bbf7b8534699638ecb7db203263b3`. The two tiers ran concurrently with two Rayon workers apiece.

| Tier | Suite hash | Passed | control_flow | Other outcomes |
| --- | --- | ---: | ---: | --- |
| Hard Quick | fda861e9c6645986 | 1024/1062 | 6/6 | 32 trace mismatches and 6 decompiler timeouts |
| Quick | 129598ee2db56d2e | 1060/1062 | 6/6 | 2 decompiler timeouts |

The two Quick timeouts were `limits_constants` at O0g2 and O2g2. Both passed a serial Rosetta gallery replay on the same engine. The raw full scores above count both timeouts. The call trace for `control_flow` matched in all twelve round trips across the two tiers.

The complete project test suite passed 2,129 tests. The native reconstruction boundary suite passed 20 tests.
