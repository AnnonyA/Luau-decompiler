# Runtime-context scope

Project-authored Luau compiled with the official Luau 0.747 CLI:
`luau-compile --binary -O0 -g2 source.luau` (also O1 and O2). The first
native O0g2 result on `cbf45eb1043e5ca9e5405745eebf00ed3d8ab6cd`
printed `true 9 10 8` without context. With the fresh hints
`api → Launcher, value → count, i → index`, evaluation failed with
`invalid argument #1 to 'abs' (number expected, got nil)`; declaring a
suggested `out → math` instead shadowed the library and failed to call its
method. These failures are optional presentation bugs, not Spoof results.

Reference: Tovek `77edf387bf280a2f4d46d57ac85d5c4f071b763f`,
`ast/src/replace_locals.rs`, keeps read and write substitutions tied to
lexical identity across nested blocks. We verified the Luau 0.747 compiler's
local, parameter and loop scopes in `Compiler/src/Compiler.cpp`. This
implementation uses our own declaration and reference analyses; no Tovek
implementation was copied.
