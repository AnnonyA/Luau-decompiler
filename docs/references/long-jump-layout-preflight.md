# Rejecting an unencodable large layout before materialization

[Luau 0.747's bytecode definitions](https://github.com/luau-lang/luau/blob/0.747/Common/include/Luau/Bytecode.h)
give ordinary conditional branches a signed 16-bit displacement. A legal
input can exceed that range only *after* the decompiler schedules its basic
blocks differently. The existing relocation rejects that schedule and keeps
the original prototype.

With contiguous decoded PC spans, the new PC of an instruction equals the
new start of its block plus its old offset in that block. The preflight uses
the same scheduled block order and counts every inserted one-word bridge.
Only the ordinary signed branch class is checked; FASTCALL, FINCONSTRUCT,
LOADB and JUMPX remain on their existing encoding paths. If there is no
proven rejection, the original relocation runs unchanged. The bounds on the
preflight select a cheap optional optimization, not a change to any bytecode
or decompiler limit.

The retained Rosetta 7 `limits_jumps/O0g1+x7` input at suite
`4d2ac9e8c5287f27f151bc4ad2c67ad35f489093` has 170,023 decoded
instructions. In an isolated layout probe, its branch at PC 3 would move
from displacement -2 to +68,001. The previous path created all 170,023
relocation entries before rejecting it. The new path skips those entries
and returns the same prototype.

Two counterbalanced layout-only samples per implementation took 1,022 and
467 ms CPU before, and 145 and 246 ms after. All returned the same input
object. In separate phase-probe processes the peak RSS was 194,548 KiB
before and 159,696 KiB after. These are diagnostics of the isolated layout
stage, not an end-to-end timing or a Rosetta score. Unit tests cover the
+32,767 / +32,768 boundary and preserve the existing distinction between
synthetic bridges and native interrupt jumps.
