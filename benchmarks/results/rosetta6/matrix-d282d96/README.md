# Rosetta 6 Matrix

- Measured LUVEX commit: `d282d96156965f5a8a10ac7feacb3c0fb1ad5be8`
- Stock Rosetta: [`cfbdabca80a74b7742aa39bd62483c5b6075c5ac`](https://github.com/Scrensayol/rosetta/commit/cfbdabca80a74b7742aa39bd62483c5b6075c5ac)
- Tier fingerprint: `251c7ebc53c8ca04`
- Official result: **952/952 eligible round trips**, with 308 unusable originals out of 1,260 requested profiles
- Same output on the repeat: **952/952**; separate exact-call metric: **931/952**
- [Full report](luvex-matrix.json), SHA-256 `05497ce140f95c9b45425e2641e41bbd72fd4c9a2454408ca0f76db0927fef44`

Run from the pinned Rosetta checkout after building the pinned LUVEX engine:

```sh
cargo build --locked --release
./compilers/build.sh 0.3.8+luau545 0.8.0+luau609 0.9.0+luau624 0.12.3+luau663 0.17.0+luau701
ANNONYA_DIR=/path/to/built/luvex RAYON_NUM_THREADS=9 \
  ./target/release/rosetta bench --tier matrix \
  --decompiler 'luvex=./adapters/annonya.sh {}' \
  --version luvex=d282d96156965f5a8a10ac7feacb3c0fb1ad5be8 \
  --gallery --out matrix-results
```

The binary and adapter receipts are in [toolchain.sha256](toolchain.sha256).
Binary hashes can differ on a different build host. The runner, input cases,
compiler versions, adapter and scoring were unchanged.
