# Shared open result packs

The [Luau 0.747 VM at SETLIST](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp#L2482)
consumes all values up to the VM top when its count is zero. Distinct branch edges
can supply that top through two fixed-input calls with open results. Rendering
either arm as a scalar if-expression discards every result after the first.

The [pinned Tovek lifter](https://github.com/Kiet1308/Tovek/blob/77edf387bf280a2f4d46d57ac85d5c4f071b763f/luau-lifter/src/lifter.rs#L1015)
also distinguishes fixed values from the open list tail. Our implementation is
independent. When both predecessor blocks execute byte-identical call packets,
it makes them use one producer while leaving their evaluation of arguments and
callee state in place. A generic FASTCALL and its ordinary fallback remain
together, and both paths still feed the original SETLIST. Different call arity,
fallback operands, builtin IDs, and interrupting transfers are not merged.

The native test checks that the selected call runs once and that its nil hole
and following result survive insertion. The stock Rosetta 6
`constants_torture/O2g2+x7` witness preserves the full observable bit strings;
the bug truncated the multireturn, not the underlying numeric constants.
