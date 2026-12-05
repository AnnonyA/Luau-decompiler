# Deferred native record preludes
The record has a reserved one-key field initialized by a cacheable closure.
The two controls move the original callee read earlier or introduce a
captured binding. Compile with `luau-compile --binary -O2 -g1 record.luau`
and g2, also for both controls. Compiler SHA-256:
`e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
