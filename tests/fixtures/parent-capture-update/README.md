# Parent read/modify/write after a value capture

Project-authored source, compiled by the stock Rosetta CLI at
`4d2ac9e8c5287f27f151bc4ad2c67ad35f489093` (Luau 0.747).
Each binary uses `rosetta compile --profile PROFILE source.luau -o PROFILE.luauc`.
The spoofed O0 profile copies the getter's upvalue before the parent overwrites
its own lexical slot. The setter takes a reference to the new value; this is
not a sibling REF of the SSA value originally captured. Ordinary O0/O1/O2
are controls. The separate sibling-capture-cell regression covers the case
without a parent write in between. Neither fixture is an official suite case.
The native VAL/REF invariant and reference revisions are documented there;
this additional SSA proof was implemented independently.

First independent result on `5ab85a886ce75c59642ad3a6d07ed9b4b8d61e06`:
O0g2+s4 printed `0, 8` for the two getter reads; the native original printed
`-2.5, -2.5` (the same setter and returned arity in both).
