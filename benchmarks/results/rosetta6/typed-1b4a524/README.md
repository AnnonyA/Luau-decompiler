# Rosetta 6 Typed: 204/204

- Engine: [`1b4a52458c7d7f04419dd3fa79892d8c8d625212`](https://github.com/AnnonyA/Luau-decompiler/commit/1b4a52458c7d7f04419dd3fa79892d8c8d625212)
- Rosetta: [`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`](https://github.com/Scrensayol/rosetta/tree/cfbdabca80a74b7742aa39bd62483c5b6075c5ac)
- Stock suite: `ffeee808b0a3ee0f`; all 34 programs at the six original profiles
- Result: 162/162 case profiles and 42/42 library profiles. Output repeated on all 204 passes. The separate exact call comparison matched 198/204.
- [Official benchmark workflow and raw artifact](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47329847673)

The two remaining O2 Typed Promise profiles pass after reconstructing proved native closure factories. Their fixed/fresh captures and assertion order are checked by the accompanying engine regression tests. This is a result for the above engine commit, not a result for every Rosetta 6 tier or for the version on `main`.

Verify the unmodified result with `sha256sum -c report.sha256`. Reproduction uses the official `typed` benchmark with its stock profiles and `adapters/annonya.sh`. Checksums for the adapter and the measurement runner are in [provenance.txt](provenance.txt).
