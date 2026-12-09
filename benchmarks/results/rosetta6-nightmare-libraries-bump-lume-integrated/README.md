# Nightmare Libraries: Bump and Lume integration

Six focal Rosetta stock runs, not a complete Nightmare or Libraries report.

- Measured engine: `5d5b600ce39c91fb5ae8d7e303b92d7f54900a70`, exact tree `a3ff78a3496d8c3610a63d7a4e0d4d393b11d7ec`, on `21ad8e3`. Engine and test deltas from `41f9d0a` (Bump) and `4beab34` (Lume). Both scratch-pressure test additions retained, plus the new native open-argument test.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`. Serial stock `check libraries/<case>` with `O0g2+x6+o2`. Captured bytes compared with the frozen inputs using `cmp`.
- TypeScript and 103/103 targeted tests with native VM enabled; default full engine suite: 4,831 passed, 38 skipped, zero failures, 357.97 s. The first full suite attempt was interrupted and was not counted. Successful suite log SHA-256 `15b893fdc0a069d6d7587f8e25b1f1e1ddc2f80e73704a47c19ddd202e822326`.

| Case | Result | Wall incl. setup | Decompiler CPU ms | Bytecode SHA-256 | Report SHA-256 |
|---|---:|---:|---:|---|---|
| [bump](bump.json) | 1/1 | 39.147 s | 27546.001 | `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607` | `71fd6d9588ab792b24215cf9581d531742f23d2341dea17478876df0dbc6481b` |
| [lume](lume.json) | 1/1 | 35.285 s | 24512.428 | `bc4b7b282565594a5b781c3cda3e2084cbac422236fe17fa4101140ae7571a87` | `43fb240c4b536fa757e40c8a8947a31b9d3b02ce0cb689f0f98c2ee59ea050e0` |
| [t](t.json) | 1/1 | 31.890 s | 22587.743 | `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72` | `508e97b3a4de7ff6b2e0c9796dfd8c44ef009fcd2af100197fbc9dcded06b251` |
| [tween](tween.json) | 1/1 | 27.436 s | 19309.953 | `a276ebecd1dd9315aa4a0565ccc714ad6cbef7ddc6339bff7e4a346258e9976d` | `915458b199959f2205823657451b448cb588afe5f4fe69e02ed14b2595308455` |
| [inspect](inspect.json) | 1/1 | 20.046 s | 15610.115 | `694745bb7139078a62302db7cb0a02afdfd0940fe65e9643e42e1440add3e6ce` | `693a6d6f8300003fe6e7a43eb6be12fba413e62088599262c554661c570c41da` |
| [tableutil](tableutil.json) | 1/1 | 20.047 s | 15395.163 | `06d8f7ac3508ad364d2aae7b798e5a7ebcd36f0d7cbd8d4cd2f55ff210ede77c` | `ea8316c419f8e84c565fed6101fd2cf22f42e64c095f0857b18fd02a76b8678f` |

The [official full Nightmare result](https://github.com/AnnonyA/Luau-decompiler/actions/runs/48222859033) remains 306/739. This branch does not establish the current pass count of the whole Libraries cohort.
