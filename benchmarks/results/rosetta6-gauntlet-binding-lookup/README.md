# Gauntlet lexical lookup: frozen bytecode A/B
Engine base `c4871599a15120dab3bee28e2ae6b562df2ee194`; optimized engine `e2cb00474bf04743dd2e8495117249494d7f6727`, tested tree `bf6523979c1d6c2cfc6703a6cb28a21ce3dcd14f`. Only the lexical binding walker and two test additions differ.

The same-state visible binding map replaces a scope-stack search. Nested scopes keep rollback records per declaration (including duplicates) and restore them after any repeat test. There is no AST or cross-pass cache. On a separate counting build, 21,657,378 references in nasty25398 took up to 22 scope Map probes; only 15.88% took one or two. That instrumentation was not used in the timings.

[Raw A/B/B/A timings and printed-source hashes](abba.tsv), direct Node CLI elapsed wall, tests serialized. Hash strips only the ordinary timestamp banner. For each case all four normalized outputs match.

| Frozen O0g1+x7+o1 input | Bytecode SHA-256 | Base → candidate median wall |
| --- | --- | --- |
| nasty25398 | `6b678ea6d0dbfdaa4457e5a09c11535f5c2ba4b0d90cde0f658ad1982ab6b800` | 19.723 s → 17.847 s (9.5% less) |
| nasty25628 | `5a94003cff1bce06d77e8c9f8c2f7e8782e86d6a680e03292284a6c5dd0a0a21` | 7.148 s → 6.674 s (6.6% less) |

TypeScript, 38 focused tests, and 4,835 full engine tests passed (38 skipped). Full engine log SHA-256 `85d4f4934022d1631746d669905232f05ff16812385725f4c09da57338500fa9`. With stock Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, serial one-seed nasty fuzz and the unmodified adapter, both candidate round trips also passed (22.4 s / 11.3 s runner wall); the captured bytes matched the frozen files with cmp. The timing percentages concern only the separate local CLI comparison. No change to Rosetta, limits, or official tier scores.
