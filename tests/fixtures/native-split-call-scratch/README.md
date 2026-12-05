# Packet scratch lifetimes
This narrow source uses consecutive fixed-result argument lists which share
physical scratch registers. Frozen native O0/O1/O2 × g1/g2 bytes use
`luau-compile --binary -O0 -g1 split.luau` and the other five combinations.
Compiler SHA-256: `e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
