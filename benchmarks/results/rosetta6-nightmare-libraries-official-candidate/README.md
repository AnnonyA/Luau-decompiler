# Nightmare Libraries: official-engine integration

These are four focal stock checks, not a new Nightmare tier result.

- Engine: `21ad8e36a6e2e468a585a2dc6b0c8f4adbbd2356`, tree `f7e0142819a889808a395b933dc8addbd2269e19`; parents `b7f2c4f` (official measured engine) and `a29a2bf` (Libraries). The two shared source files were combined from `5b43c33`. This tree does not include the later Bump lifetime patch or the experimental Lume probe.
- Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock adapter SHA-256 `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`.
- One stock `rosetta check libraries/<case>` at a time, `O0g2+x6+o2`. The wrapper captured input bytes and invoked the stock adapter. The t and Tween bytes also matched frozen local copies using `cmp`.
- TypeScript compiled. 68 focused tests passed. The exact tree's default engine suite passed 4,825 tests, with 38 skipped and no failures (360.49 s). Suite log SHA-256 `bcc70fe0db27e6553952f3c8fa3fc60b455ed15233513d99299bb61fa481ddd5`.

| Case | Result | Wall incl. setup | Decompiler CPU ms | Bytecode SHA-256 | Report SHA-256 |
|---|---:|---:|---:|---|---|
| [t](t.json) | 1/1 | 31.297 s | 21206.196 | `be6bbdd431ce0f34d1aaa7283c7f700a7561b07523596b546b198b5e0eebdc72` | `12b03d8ec4043ae43081cd804ef0fa72e46fc5dd7a48f3d91e075c67e3db52b3` |
| [tween](tween.json) | 1/1 | 26.601 s | 18887.447 | `a276ebecd1dd9315aa4a0565ccc714ad6cbef7ddc6339bff7e4a346258e9976d` | `848ccba48ea72a9e726c6d14edae8a02fe636bf47c946d4cac25f248d7fbf203` |
| [inspect](inspect.json) | 1/1 | 18.408 s | 14808.963 | `694745bb7139078a62302db7cb0a02afdfd0940fe65e9643e42e1440add3e6ce` | `8a2aadd9bd86c85400717ff0840d8f578ccf0da5f2fa811f75e20449872213db` |
| [tableutil](tableutil.json) | 1/1 | 20.331 s | 15402.775 | `06d8f7ac3508ad364d2aae7b798e5a7ebcd36f0d7cbd8d4cd2f55ff210ede77c` | `e8ad17e0cdec5511bed4a90226f86a5294df7cf01e23ab633b0300a311ff4a03` |

The official full score remains [306/739](https://github.com/AnnonyA/Luau-decompiler/actions/runs/48222859033).
