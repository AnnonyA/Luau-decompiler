# Promise cancellation at O0g1+x5

The binary is the original 131,518-byte Promise module from Hard Quick. Its SHA-256 is `a1cac45c777b2787be01a7dcba04220b7d2b7853b1b64d9745c39d299200fa94`. The library's MIT license is included. [Actions artifact](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46435338229/artifacts/15387384146)

At `e6c6c068`, the first failing spec assertion is line 25 of the log. The cancellation hook had already removed the child from both queues. Inside `cancel`, prototype 72 calls `pairs(self._consumers)` on either incoming edge (original word PCs 176 and 189). Both calls write R2, R3 and R4. The shared FORGPREP at original PC 75 reads the merged iterator. The decompiler declared three new locals in each arm, leaving the outer iterator nil. This raised an error before cancellation could finalize, including for an empty consumer table.

Fixed-count calls now write the existing SSA join bindings together in one assignment. The call stays on its original edge. The two cases in `spec.luau` check that a cancelled child stays silent and a live child receives all four arguments, including a trailing nil. A separate synthetic CFG uses two different iterator factories. This change was implemented independently. References were the official CALL and FORGPREP semantics and Tovek's tests for register identity across a join. [Luau VM](https://github.com/luau-lang/luau/blob/c87565b8b0db5d5d5bfd2b8b00ad6573e5d06d9f/VM/src/lvmexecute.cpp) · [Tovek](https://github.com/Kiet1308/Tovek/blob/ce2ea3325547fa3896f274b68013386338039040/luau-lifter/tests/register_phi_webs.rs)

## Replay

Build the decompiler with `npm ci && npm run build`. Build Rosetta at `5806735e41e6ecfe236991bc06bffabb35459dd7` with `cargo build --locked --release`. From the decompiler checkout, replay the saved bytes with the command below.

```sh
tests/fixtures/promise-cancelled-queue/verify.sh \
  /absolute/path/to/rosetta /absolute/path/to/rosetta/target/release/rosetta "$PWD/dist/cli.js"
```

The script verifies the input digest and recompiles just the recovered text at O0g1. Both byte buffers go through Rosetta's library VM with each spec. Set `CARGO_TARGET_DIR` to an existing build cache to reuse dependencies. Passing the base CLI reproduces the cancellation failure.

[Saved before, after and oracle traces](traces.json) include the complete spec log, final state, termination, and call count and hash. The focused traces agree exactly after the fix. The full spec agrees on all 104 log lines, final state, termination and 3,074 calls. Its first remaining tracer difference is call 1,591, which records an error traceback containing source locations and reconstructed function names.
