# Rosetta 5 Hard Full starting point

- Engine: `149c23c942c92622e8c8db8110b5b0ddae196a32`
- Rosetta: `5806735e41e6ecfe236991bc06bffabb35459dd7` (suite fingerprint `392df08259c2d2e7`)
- Complete Hard Full result: **12,107/12,462**. 354 mismatches and one recompile failure.
- Profiles: `O0g1+x5,O1g0+x2,O2g1+x4,O0g0+x1,O1g2+x3,O2g2+x5`.
- **353** of 355 nonpasses are on x5. The gallery clips 87 generated failures; the full report retains their verdicts.
- [Official run, full report archive and exact bytecode inputs](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46456450462). Report ZIP SHA-256: `0a6b2eab0d9f027a0b7eef8382ee23143b2fe8cd73e475bc99ae4d41487ec6f2`.
- Exact input ZIP SHA-256: `2665029f01b4b40d6a68433b6c0bad6ef36ede55d27781883be17f70ff9b682e`; 12,456 distinct raw bytecode digests preserved. The run captures by content, so duplicate inputs are stored once.
- This records the baseline only. Targeted diagnostic replays on later engine commits are not Hard Full certification.
