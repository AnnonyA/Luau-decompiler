# Rosetta 6 Quick source similarity
Coordination: [#105](https://github.com/AnnonyA/Luau-decompiler/issues/105).

Base: `4b9b8667b7be349a911aa35ec10b2e0c89e34f97`. Rosetta: `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`; Quick fingerprint `288340af7fce3175`.

## Published reference

The [stock Quick report](https://github.com/AnnonyA/Luau-decompiler/actions/runs/47254708037) measured engine `45748423ee3521e26eb216f5c81e19a9c26469e7`: 81.2270515141% source similarity, 1,263/1,263 behavioral passes, 3 unusable originals. Report SHA-256: `c97b3ef6008f856df1b4423acfb4b034d8792ad77754c13b37026bc7a46f4fc2`.

The measured revision and this branch's base have no differences in `src/`, `package.json`, `package-lock.json`, or `tsconfig.json`. The reference is published under the measured revision, not relabeled as a new run. A fresh stock-adapter run at the base is in progress.

## Acceptance

Compare two full Quick runs and the exact intersection of passing rows. Retain input byte hashes and any rows that change verdict. Require zero previously passing rows lost. Keep Rosetta, compiler profiles, and official scoring unchanged. Obfuscated is out of scope.

For an unmodified Rosetta checkout at the pinned revision, after building both LUVEX and Rosetta:

```sh
ANNONYA_DIR=/path/to/built/Luau-decompiler RAYON_NUM_THREADS=9 \
  target/release/rosetta bench --tier quick \
  --decompiler 'luvex=./adapters/annonya.sh {}' \
  --version 'luvex=4b9b8667b7be349a911aa35ec10b2e0c89e34f97' --gallery --out results
```
