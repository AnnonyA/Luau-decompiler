# Bounded framed reader pilot

Motor base: dd982b2b43208515c9262e3c8ff825b6b238aa72.
Rosetta: cfbdabca80a74b7742aa39bd62483c5b6075c5ac, stock adapter and rules unchanged.

- Official framed bytecode only, CLI decompile path: at most 512 additional real operations per frame and 1,024 per input. Default API, explicit user limits, existing raw storage budgets and input byte ceiling are unchanged.
- Both exact deep_branches blobs decode; the largest frame contains 500,326 operations in each.
- O2g1+x7+o3 changes from refused to stock pass (1/1).
- O1g2+x6+o3 changes from refused to stock decompilation timeout (0/1).
- The reported profile outcomes are serial local diagnostics, not a full Nightmare run or a new score.
