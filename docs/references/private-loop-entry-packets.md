# Outside paths into a loop test packet

A loop can have an outside edge into an ordinary setup block also used by
its backedge. In that shape the selected test does not dominate all of the
loop, and treating that backedge as an exit loses later iterations.

The control-flow decoder can join two fixed-input, single-result call
packets only when their truthiness tests resolve to the same ordered
destinations. The proof never traverses a native JUMPBACK or JUMPX as a
no-op. A later branch-local scratch copy becomes redundant only if every
feasible path proves the direct source; the guard's polarity and any
infeasible incoming edge are part of that proof.

When the remaining outside edge enters before a short linear register
packet, it gets an identical private copy. Incoming conditional and
fallthrough transfers keep their other destinations. The original loop
edge, register effects and polls stay intact. ADDK can have observable
effects; it is still evaluated exactly once at the same point on each
taken route. The proof does not duplicate any tests, calls, closures,
constructor packets or heap accesses. Tests cover opposing guards, a real
poll, differing scratch sources and ordered __index calls on both entries.

This uses [the official Luau VM](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp)
as the semantics reference and the pinned Tovek reader documented in the
capture reconstruction notes as an independent reference for keeping
native control-flow roles. No competitor implementation was copied.
