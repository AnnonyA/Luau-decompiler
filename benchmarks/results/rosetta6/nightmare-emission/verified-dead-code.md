# First verified Nightmare mismatch fix: dead_code

Pinned Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747.
Control engine `b3e649b4002f371c2b1e90e8d67ea06f4d975853`, candidate
the engine in this commit. One stock Nightmare profile `O0g1+x7+o1`.
No separate Obfuscated tier ran and no suite, configuration, scorer, or
harness code changed.

| Case | Baseline | Candidate |
| --- | --- | --- |
| dead_code | mismatch (returns without printing) | pass (prints `alive`) |
| numbers | pass | pass; decompiled output byte-identical |
| Eight reviewed cases | 1/8 | 2/8 |

The other six mismatches still fail and are not claimed fixed. This is a
focused check, **not the official full Nightmare result**.

- Exact `dead_code` bytecode SHA-256:
  `723ec28a04cde3e7d75de2a403d788544be50da9517e0357f06aa2dbd0eeffac`
- Exact `numbers` bytecode SHA-256:
  `1831ea8df88a085b9d8d715cfa7b98940d1c9e7e34c633778bdc50d93f7c3328`
- Both `numbers` outputs SHA-256:
  `f622181c5a939ead99bfadfd84d13674c0c3c4baa29a28971e44a9057d7174ad`.
- [Stock paired report](paired-o0g1-x7-o1.json) and
  [all eight input hashes](focal-sha256.txt). Each adapter invocation compared
  the incoming raw bytes to the frozen file before running the stock adapter.

## What went wrong

1. The numeric-for packet could enter two equivalent lookup paths and
   exit through two equivalent copies of a fixed-arity continuation. The
   normalizer now requires matching native operands and paths before
   reusing one entry and exit. Different copied exits are a negative control.
2. While emitting a loop arm, a jump to that arm's exclusive shared boundary
   could be incorrectly printed as `break`. Keep the shared suffix where
   its enclosing region owns it; a jump to the actual loop exit still breaks.
3. With that suffix restored, an inner loop still emitted only its first
   trip. The new pretest pass proves equivalent comparison, subtraction,
   register copy and truth test on both entries and retains the one the
   native loop reenters. It refuses a different register effect.

Build and typechecking passed. **67 focused tests passed** in five files,
including native execution with the Rosetta-pinned VM/compiler. The authored
reduction covers zero, one and multiple iterations on both branch inputs,
with a preserved trailing nil. Existing controls cover native capture cells,
different numeric entry lookups, callback order, early exits, and open packets.
The [baseline diagnostic](README.md) has the stock command and instructions
for regenerating the frozen bytes; the paired invocation changed only the
decompiler command for the second engine.
