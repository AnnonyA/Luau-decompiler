# Rosetta 6 Nightmare: Imports, optimized profile

- Case/profile: `imports/O2g2+x7+o4`
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Luau 0.747
- Frozen bytecode SHA-256: `56679cffa17f14834b35faba7352bb681a3577d16bb9bfb05614f27fee5a4a42`
- Published baseline: `3c5901575a1d5cf649a9d3b9d3c65fad8f7ec03f`
- Tested engine tree: `d684a84768c5d1f71e9e78ecf7d8ef4367d7da85`
- Before: 0 of 3 output lines. After: all three lines and terminal state match.

The first dispatcher iteration used a guarded copy of the indexed read that the native backedge also executes. The normalizer now matches the read operands, subsequent field reads, and both continuations before sharing the backedge header. It retains the guard when a different index, successor, or observable scratch value would change behavior. Scratch liveness follows repeated truth tests and treats an open result as constraining only its immediate consumer, not as a definite write to an old slot.

The native test executes the original and the normalized instruction stream, observes indexed metamethod calls and their order, and checks the legitimate alternate key, successor, and scratch cases. A separate control preserves the already-passing Imports profile. This change was validated without the unfinished O1 scratch work and with Rosetta's original profiles, limits, and scoring. No separate Obfuscated tier was run.

| Profile | Before | After |
| --- | ---: | ---: |
| [`O2g2+x7+o4`](imports-paired-O2g2-x7-o4.json) | 12 / 13 | 13 / 13 |
| [`O2g1+x7+o3`](imports-paired-O2g1-x7-o3.json) | 1 / 1 | 1 / 1 |
| [`O1g1+x6+o4`](imports-paired-O1g1-x6-o4.json) | 5 / 5 | 5 / 5 |
| [`O0g1+x7+o1`](imports-paired-O0g1-x7-o1.json) | 8 / 8 | 8 / 8 |
| **Paired sample** | **26 / 27** | **27 / 27** |

TypeScript build and whitespace checks passed. Focused native suite: **274 passed in 20 files**.

Full LUVEX suite (default runner): 4,229 passed, 29 skipped, 3 failed.
The same failures recur on the published baseline; no new failures were observed:
- `phi-open-list-owner.test.ts`: finishes the original private list before trailing work (observed tail)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (different argument)
- `shared-call-entry.test.ts`: shares a peeled argument prefix only if it enters the identical fixed call (interruptible adapter)

This is not an official full-tier result.
