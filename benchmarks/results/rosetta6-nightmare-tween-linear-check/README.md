# Nightmare Libraries: t and Tween on a single engine

Focal stock checks, not a Nightmare tier report. No changes to Rosetta, limits or eligibility.

- Engine: `a29a2bf9710157a74b547891ca08b07307476918` (tree `420770d63eb744fd7d78593df37a93c7352cd0af`), clean `ca718736` plus the exact two-file peer patch `b430eb9`.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`.
- Command: stock `rosetta check libraries/<case> --decompiler 'luvex=<capture wrapper> {}' --profiles O0g2+x6+o2 --work <dir> --report <dir>/verdict.json`; one check at a time. The wrapper only copied the input and exec'd the stock adapter. Both captured files were byte-for-byte equal to the frozen originals.
- TypeScript build and three focused scratch-pressure tests passed. Full engine regressions were run on the base, not on this exact combined tree.

| Case | Result | Wall incl. setup | Decompiler CPU ms | Input SHA-256 | Raw JSON SHA-256 |
|---|---:|---:|---:|---|---|
| [t](t.json) | 1/1 | 32.679 s | 23147.517 | `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72` | `94c58f93cf81593354bcfb73a99bce42ad714314d7ce1142d4cbbabf7ce4bed3` |
| [tween](tween.json) | 1/1 | 26.608 s | 18332.99 | `a276ebecd1dd9315aa4a0565ccc714ad6cbef7ddc6339bff7e4a346258e9976d` | `a8570b5d59d3c7341565c0667b7c4d0b41e929c8f07fe6d824d688cbb2c73476` |
