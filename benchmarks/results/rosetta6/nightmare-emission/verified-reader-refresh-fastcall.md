# Nightmare: preserve captured arguments across native reader and dispatcher edges

Rosetta 6 `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, Nightmare fingerprint `32d8b442d145c0c7`, Luau 0.747. Baseline engine `7ceda1f533342ea054b3e751b6ba61a429de9424`. The unchanged stock adapter ran only after the bytecode was compared byte for byte against its frozen sample; no case, profile, limit, runner or scoring change.

`captured_args/O1g1+x6+o4`, SHA-256 `13291eae171e2ab3d5268fc9bc9da14f779520f7ecf63a884404f2717934395b`: **mismatch → pass**. Baseline produced no lines and errored trying to index a nil reader result. Candidate produced all eight expected lines and returned normally.

The reader uses copied numeric entries. The proof now covers both identical physical exits and copies of the indexed reader and comparison. A matching FASTCALL1 packet includes the native selector, argument, import, fixed one-result fallback call and both subsequent comparison edges. The dispatcher had already fetched the current record when taking its outer edge. Its jump now uses the exact matching field-load suffix of the inner refresh, without repeating the record lookup or any state write. Both entry and continuation must agree on effect order and live register values.

| Stock sample | Baseline | Candidate |
| --- | ---: | ---: |
| `dead_code`, `captured_args`, `strings` at `O1g1+x6+o4` | 1/3 | [2/3](capture-pair-o1.json) |
| `dead_code` and `numbers` at `O2g2+x7+o4` | 2/2 | [2/2](capture-pair-o2.json) |
| Eight previously passing cases at `O0g1+x7+o1` | 8/8 | [8/8](capture-pair-o0.json) |
| **Focused total** | **11/13** | **12/13** |

The two minimized positive fixtures fail on the baseline and pass on the candidate. The FASTCALL fixture checks one metatable read per iteration, both comparison outcomes and preserved iteration order. Negative controls retain a different fallback import, lookup index, test successor, copied field, or record source. The profile's +o4 transform is declared by Nightmare; the separate Obfuscated tier was not run. This is not the official full Nightmare result.

Build and 171 focused tests passed. The separate two-file controls were 25/27 on the baseline and 27/27 on the candidate.
