# Nightmare Libraries: row and scalar staging

Focused comparison only; not a new tier report.

- Engine base: `ca718736054d0d0205609997c18bc33c93d51fe9`. Rosetta `cfbdabca80a74b7742aa39bd62483c5b6075c5ac`, stock runner serial, Luau 0.747.
- `bump/O0g2+x6+o2`: exact input `f89625c2aef8b54236d3911713f53ed3e55a2b4adf79b80ac0c219bf66693607`. [Base](bump-base.json) hit the 200-local limit. [Candidate](bump-candidate.json) and [repeat](bump-repeat.json) pass 1/1 (42.3 s and 41.3 s total, including original preparation).
- `lume/O0g2+x6+o2`: exact input `bc4b7b282565594a5b781c3cda3e2084cbac422236fe17fa4101140ae7571a87`. [Base](lume-base.json) exceeded 255 registers. [Candidate](lume-candidate.json) and [repeat](lume-repeat.json) recompile, but fail during module initialization. Lume is not a new pass on this tree.
- Existing safe row and scalar staging can run on the same tentative block before checking the resulting lexical peak. Scoped blocks now include earlier enclosing locals and loop binders in the budget, without billing enclosing locals to separately compiled closures.
- Native execution tests retain evaluation order, captured table identity, nil values, and return arity; the unpressured nested function control keeps normal locals. No changes to Rosetta, its limits or the engine's reader.
