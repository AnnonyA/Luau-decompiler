# Extended official framed-bytecode CLI budget

Parent engine 8577acbe9ff552ab1462cbe7c7a773aadffb2661.
Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac.
Only previously refused profiles are used here. No Rosetta inputs, rules or runner limits changed.

The local CLI opts into a bounded path for official framed bytecode. It accepts files up to 32 MiB and can admit up to 1,000,000 real operations per frame, with an aggregate extension of 1,000,000 real operations across the module. Explicit caller limits and default API behavior are not changed. The prior raw code storage accounting still applies. Homogeneous numeric banks are checked against the frame and budget before packing, with a 4 MiB and 524,288-entry aggregate limit. Mixed/invalid banks are not admitted by the extended numeric path.

On frozen inputs, both Gauntlet profiles now decode with the extended path; default/explicit API limits still refuse. nasty25788 now passes the stock replay; nasty25674 still times out during decompilation. The 31,587,785-byte deep_branches file no longer stops at the size check in the extended path but its first oversized frame has 2,770,291 raw code words and still cannot be admitted. It was not replayed because the decoder refusal remains.
