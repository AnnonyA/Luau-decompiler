# Rosetta 6 Nightmare Libraries: t

Focused replay of `libraries/t`, profile `O0g2+x6+o2`. Not a tier report or a passing case.

- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock `adapters/annonya.sh`, serial (`RAYON_NUM_THREADS=1`).
- Input captured at the stock adapter boundary: 6,632,260 bytes, SHA-256 `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72`. All three captures compared byte for byte.
- [Baseline](before.json) (`5b43c33d655e23c46a08f150628eb507b4443388`): reader rejected 534,292 instruction words before emission. A separate parser diagnostic identified 365,687 operations and 168,605 AUX words. After bypassing only that first gate in the diagnostic, the reader also rejected 159,958 distinct numeric constants. This branch starts from the published Tween reader fix `82fb145798674722fb1090166f386ee108e09dd5`.
- Candidate: one [stock timeout](timeout.json), then a stock replay that [emitted but failed to recompile](after.json). The Luau compiler exhausted its 200 local registers at line 3718 (`value136`). The timing is not consistently below the stock limit.
- Stock output after adapter header removal: 6,038,963 bytes, SHA-256 `c5156e5b22eb3bca7ba8b83a3651672aca302ebf8460ee80fde5ee8c6f7190d7`. A direct CLI diagnostic emitted the same normalized text; it does not count as a stock pass.

No suite, profile, scoring, or runner limits changed.
