# Gauntlet: three stock serial timer diagnoses
Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`. Profile `O0g1+x7+o1`, `rosetta fuzz --grammar nasty --seeds N..N+1`, serial. Base `b7f2c4f4e4939221ada22e227780e1776b082252`; integration `c4871599a15120dab3bee28e2ae6b562df2ee194`. Confirmed input equality with cmp between local engines for each row, without assuming equality to archived CI, which does not store the row input hashes.

| Case | Both replay results | SHA-256 |
| --- | --- | --- |
| nasty22366 | Pass, 13.0 s / 12.3 s total | `33fc51651d719505754ffd4c8e41c4278d8cd342bf0f3ddabfb7a51b1db4045e` |
| nasty23248 | Pass, 10.9 s / 10.6 s total | `a8473d8559423700dbe6559c5056604908a25dd42e7b876a1d8046565088568f` |
| nasty25115 | Mismatch, 9.3 s / 9.2 s total | `cc57310351910218558342f5b477004d6e6328e0331db23868726641168a6977` |

In nasty25115 the original reference printed 84 lines, but each decompiled program recompiled and then stopped before the first print; both got the same `select` error (argument 1 nil instead of a number). See the [reference](nasty25115/packed/want.txt) and [runtime result](nasty25115/packed/got.txt). Output SHA-256 base `1de125a2099a283a44a4a7fe6b2c745bd9d5bd81b4980514f0fa3f250cf38ed8`, integration `03f408ab712bce8f094942b6373bd5dbeea80978a71c4055263bb64da8836355`. The reference passes on the stock runner. This evidence does not diagnose why the output provides nil.
No new engine patch, no new official run or score.
