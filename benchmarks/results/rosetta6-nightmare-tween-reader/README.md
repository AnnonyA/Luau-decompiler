# Rosetta 6 Nightmare — Tween reader/reconstruction checkpoint

This is one serial stock-runner replay, not a complete tier or a pass.

- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; original `libraries/tween`, profile `O0g2+x6+o2`, Luau 0.747.
- The captured inputs matched byte for byte before and after. SHA-256: `a276ebecd1dd9315aa4a0565ccc714ad6cbef7ddc6339bff7e4a346258e9976d`.
- Before (`5b43c33d655e23c46a08f150628eb507b4443388`): reader refused 130,731 constants in prototype 24; no source emitted. Packed reading alone allowed decoding but hit JavaScript's argument limit while appending 138,822 statements from a single block.
- After: emitted 5,536,351 bytes with the stock adapter. The stock round trip reports `recompile_failed`: Luau reaches its 200-local-register limit at line 3020 in the emitted `value135` allocation. No semantic pass is claimed.
- The decoder uses a bounded packed representation for fully framed, homogeneous numeric pools, honors caller-provided constant limits, and keeps validation for other pools. Reconstruction appends large statement batches in order rather than spreading the batch as arguments.
