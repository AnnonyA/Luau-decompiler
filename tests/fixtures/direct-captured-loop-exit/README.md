Self-authored reduced repeat-exit programs. The frozen binaries were built with
Luau 0.747 using `luau-compile --binary -O2 -g0 <case>.luau`. Expected output
for the original is included separately. `live-cell` opens the same
iteration-local cell on both branches and updates only the final iteration
before closing. `distinct-result` computes a new scalar instead, while
`read-after-update` has observable work before the close and is a structural
abstention control for this narrowly scoped reconstruction.

`stock-captured-entry` is frozen from Rosetta 6 `upvalue_identity`, stock
revision `cfbdabca80a74b7742aa39bd62483c5b6075c5ac` (MIT), `O2g2+x7`.
Only the bytecode is consumed by the engine. The separately recorded native
stdout omits the runner's return marker.

`stock-captured-numeric-entry` is the same Rosetta case and revision compiled
as `O0g1+x7`. Its first numeric adapters and captured repeat run through
structurally different copies before the same native loop steps.
