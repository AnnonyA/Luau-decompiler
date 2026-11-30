# Hard Full exact-byte diagnostic replay

Engine `f4f98400d441d8874720229ccdfa34ebf5d9a529` reconstructed 250 uniquely identified input blobs that had failed in the complete official [149c23c baseline run](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46456450462). Each input was the original archived transform, identified by its SHA-256 and matched against the original baseline gallery output. These replays used the official Rosetta revision `5806735e41e6ecfe236991bc06bffabb35459dd7` and the original profile for each row. Only the delivered decompiler input was pinned to the original exact bytes.

**112 of the 250 previous failures pass; 138 remain.** The input hashes and row verdicts are in `baseline-sealed-replays.json`. The count is a matched-input diagnostic subset, not a Hard Full score. Rows omitted from the capped baseline gallery, two ambiguous and 16 unmatched entries were not included.
