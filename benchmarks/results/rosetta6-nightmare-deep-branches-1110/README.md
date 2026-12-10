# Rosetta 6 Nightmare: one deep_branches replay

Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac, serial check of cases/deep_branches.luau, O0g1+x7+o1. Captured decompiler input SHA-256: 4335fc26ef2cf11f431c06800a55639ac7de43809317194ed5529ff4f69e17d8, byte-compared with baseline. No official tier score.

Base 404ce4eb53ad13dc142babb16f4e651ae64c20c8 and index-only: 30s timeout. Combined engine 9a4be25bb654772014959046d5b27b14f962d2c3: pass twice (21.3s and 22.9s full round trips). TypeScript builds; graph differential 159,000 comparisons, PHI snapshot differential 4,000 comparisons including iteration order. Engine regression suite and additional stock controls are pending.
