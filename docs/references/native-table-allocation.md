# Native table reservations

Initial table capacity is VM state, not just a compiler optimization hint.
Sparse length, insertion and hash iteration can observe it. The
[Luau 0.747 VM](https://github.com/luau-lang/luau/blob/0.747/VM/src/lvmexecute.cpp)
allocates the array from NEWTABLE AUX and the hash from B. SETLIST resizes
only if its last index exceeds the reserve. The
[table implementation](https://github.com/luau-lang/luau/blob/0.747/VM/src/ltable.cpp)
retains hash capacity during array resize but re-inserts only non-nil
entries. The
[compiler](https://github.com/luau-lang/luau/blob/0.747/Compiler/src/Compiler.cpp)
counts keyed and positional constructor fields separately and subtracts the
final bare vararg from the initial array reservation.

[Tovek at 77edf387](https://github.com/Kiet1308/Tovek/blob/77edf387bf280a2f4d46d57ac85d5c4f071b763f/ast/src/table.rs)
tracks allocated hash shape separately from the table's fields and guards
constructor folding on that basis. We independently use the VM and compiler
invariants above; no Tovek source was copied.

For arrays bounded to sixteen slots, preserve the requested size with
positional nil padding. The proof requires ascending, known in-array writes
and excludes open result packs. It also excludes effectful standalone
indexed stores. The printer rechecks the field order after AST rewriting.

A noncanonical mixed reserve can be recreated without a library lookup.
A keyed literal with a bare vararg initially has zero array slots. Fill its
hash with nil-valued integer seeds to request the size, then pass exactly the
necessary number of positional nils through the vararg. SETLIST grows the
array and removes the seed nodes without changing the hash capacity. Any
proven inert, ordered stores then run on the fresh table. No original
operands, callbacks, metatable operations, or global reads execute inside
the synthetic helper. Its register use is local to the helper rather than
the surrounding prototype. This covers at most sixteen array slots and
sixteen hash nodes. Use ordinary syntax when its capacity already matches.

This is not a general reimplementation of Luau tables. Hash-only capacity,
large reservations, collapsed writes, potentially effectful mixed
initializers and a SETLIST following a possible rehash are not synthesized.
Native test oracles use independently authored tables and check sparse
length, insertion, identities, iteration order and the absence of seed
keys at O0, O1 and O2.
