# Rosetta 6 Nightmare: Promise local-register pressure
Engine base: `23085f82077fbb7e15e1bedc6c14c4029a8eadf5`. Rosetta:
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`. Serial stock check, unchanged
profile `O0g2+x6+o2`, Luau 0.747 and Node 22.23.5. The capture wrapper
requires SHA-256 plus byte-for-byte equality with each frozen input before
calling the stock LUVEX adapter.

| Case | Frozen SHA-256 | Result | Round trip |
| --- | --- | --- | --- |
| Promise | `274430831a9668bacdd82aeea50bb17a226083c001697c6f8da4efcceec50bcc` | [0/1 recompile](https://github.com/AnnonyA/Luau-decompiler/blob/08c44af946bd23852ac7e56572380c83e4c0d0ec/benchmarks/results/rosetta6-nightmare-libraries-overcap/promise-candidate.json) → 1/1 twice | 50.2 s / 46.7 s |
| Fun | `ee0100b4607feff828398bb0954f4d26a02c6f6a0bf32aec381eb30b797adc59` | 1/1 retained | 39.4 s |
| Bump | `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607` | 1/1 retained | 37.2 s |
| Tween | `a276ebecd1dd9315aa4a0565ccc714ad6cbef7ddc6339bff7e4a346258e9976d` | 1/1 retained | 26.7 s |

The offending lexical body had 581 proved scalar candidates and 40
inherited active locals. The old 512-slot search declined it entirely.
The wide route uses one private scratch entry per proved binding, does not
build a wide scalar declaration and accepts the change only after checking
the real lexical peak. Original evaluations, including single-result
adjustment and captured bindings, keep their position and behavior. Frames
of at most 512 candidates use the original path. A native 550-binding
regression exercises order, nils, global-name collision and a live capture.

These are focal reports on a single candidate, not a full Libraries audit
or Nightmare score. The last official result remains 343/740.
