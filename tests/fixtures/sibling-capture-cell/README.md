# Sibling capture-cell lifetime

The source is project-authored. Rosetta 7 (4d2ac9e8c5287f27f151bc4ad2c67ad35f489093,
Luau 0.747) compiled each binary with `rosetta compile --profile PROFILE
source.luau -o PROFILE.luauc`, without disabling transformations. O0g2+s4
copies the getter's upvalue (VAL) and subsequently opens a cell (REF) for
the setter. The other three controls have REF/REF instead. The programs
exercise table identity, a leading nil in a returned pair, and how a setter
affects each getter. They are regression inputs, not the official suite.

Reference: Tovek `77edf387bf280a2f4d46d57ac85d5c4f071b763f`,
`ast/src/materialize_value_captures.rs`, and the Luau 0.747 VM
`VM/src/lvmexecute.cpp` (NEWCLOSURE/DUPCLOSURE and CAPTURE handling).
Our one-shot sibling check uses the engine's own SSA use IDs to decide
when a capture requires a local snapshot; no reference code was copied.
