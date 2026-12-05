# Native method and comparison arguments

Compare a same-line argument packet with a named-local control compiled
separately. The compact source compiles to NAMECALL, CALL, and dedicated
boolean diamonds before the consumer; the named control publishes a debug
local before the call. The test harness exercises metatable lookup, equality
hooks, order, fixed return arity, and the exact thrown object.

Compiler SHA-256: `e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
Compile with `luau-compile --binary -O0 -g1 compact.luau` and the remaining
O0/O1/O2 × g1/g2 combinations; the named control is O0g2.
