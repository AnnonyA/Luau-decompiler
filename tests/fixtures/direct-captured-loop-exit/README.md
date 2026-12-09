Self-authored reduced repeat-exit programs. The frozen binaries were built with
Luau 0.747 using `luau-compile --binary -O2 -g0 <case>.luau`. Expected output
for the original is included separately. `live-cell` opens the same
iteration-local cell on both branches and updates only the final iteration
before closing. `distinct-result` computes a new scalar instead, while
`read-after-update` has observable work before the close and is a structural
abstention control for this narrowly scoped reconstruction.
