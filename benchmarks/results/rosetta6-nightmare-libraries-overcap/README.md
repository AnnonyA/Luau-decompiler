# Rosetta 6 Nightmare: two previously refused Libraries profiles

Focused serial stock Rosetta checks only, not an official Nightmare tier run. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`; `check libraries/{fun,promise} --profiles O0g2+x6+o2` separately, `RAYON_NUM_THREADS=1`. The recording wrapper copied the input unchanged and then exec'd the stock adapter.

Engines: base `b7f2c4f4e4939221ada22e227780e1776b082252`; candidate `23085f82077fbb7e15e1bedc6c14c4029a8eadf5`. Byte comparisons (`cmp`) matched between base and candidate for each profile, with SHA-256 in the JSON evidence. No scoring or runner changes. Fun passed, Promise emitted but did not recompile because the emitted function exceeds 200 locals. This branch carries evidence only; it does not modify the engines being compared.
