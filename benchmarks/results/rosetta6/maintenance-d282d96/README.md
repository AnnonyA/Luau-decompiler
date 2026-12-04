# Rosetta 6 main maintenance verification

- Measured LUVEX commit: `d282d96156965f5a8a10ac7feacb3c0fb1ad5be8`.
- Rosetta revision: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, built with its committed lockfile.
- Standard `adapters/annonya.sh` SHA-256: `61602d3f2728a41fa760f86de4e311ccf53d3c820d23395b9c6f64862e0a7551`.
- Rosetta executable SHA-256: `7d45158134957a1feb1c73209393c954477b0f40e796677c78fe9ee0b46b35b8`.
- [Malformed](luvex-malformed.json): **1,230/1,230**, suite `277deb8d2f9a7395`, report SHA-256 `715a1e135f3aa1b4a4cf9441adf3ef754f980c792a6357912c7454a4502f4359`.

- [Observed](luvex-observed.json): **1,262/1,262** eligible, four unusable originals, suite `43f81749323de55a`, report SHA-256 `598d31e751878a83f3e605421e5c0c26aa9aaeac46478314d27a930ee7f2c6e1`. Exact calls matched on 1,236/1,262 and repeated output matched on 1,262/1,262. Exact calls are reported separately from the official verdict.

Malformed measures whether the decompiler finishes without crashing or timing
out when fed invalid input; it does not measure semantic equivalence. The
official report counts a clean refusal or completed output as a pass. These
results did not run the Obfuscated tier.

From the pinned Rosetta checkout, after building both projects (set the tier
to `malformed` or `observed`):

```sh
tier=malformed
ANNONYA_DIR=/path/to/built/Luau-decompiler RAYON_NUM_THREADS=9 \
  target/release/rosetta bench --tier "$tier" \
  --decompiler 'luvex=./adapters/annonya.sh {}' \
  --version 'luvex=d282d96156965f5a8a10ac7feacb3c0fb1ad5be8' \
  --gallery --out "results/d282d96/$tier"
```
