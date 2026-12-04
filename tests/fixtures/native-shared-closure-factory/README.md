# Shared native closure factories

Project-authored fixtures compiled with the stock Rosetta 6 compiler pinned
at `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; see `sha256.txt`.

- The same factory instantiates two fresh closures sharing one mutable cell.
  A similar literal captures a genuinely different cell and is not rewritten.
  Callback frame information and variadic nils are observed.
- The assertion factory is reformed only when its exact primitive guard and message
  match. A similar caller with a distinct assertion must retain it.

Both profiles are recompiled and compared for ordered native function and
upvalue types. Native VM replay compares complete stdout.
