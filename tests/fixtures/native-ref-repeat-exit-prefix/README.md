Frozen Rosetta 6 `upvalue_identity` validation, Rosetta revision
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac` (MIT).
The isolated prefix was compiled at `O2g1+x4` as supplied.
The independent observed control is compiled at `O0g2`, from the same source
with `print("finish", r)` immediately after the local cell update in the
successful `until` branch. Native stdout was captured by loading exact bytes.

The immediate-infinite prefix is a frozen Rosetta 6 mutant (mut1-95,
O2g1+x4), generated with the official seed 1 and pool at revision
cfbdabca80a74b7742aa39bd62483c5b6075c5ac. Its typed scalar update is
ADDK with positive infinity, before CLOSEUPVALS and without an intervening
scratch load. The old reconstruction left that addition outside the
lifetime of the captured cell. See ROSETTA-LICENSE.txt.

The dead-high-scratch prefix is mutant mut1-130 with the same suite and
profile. Its high literal register has no later reader or required kill.
