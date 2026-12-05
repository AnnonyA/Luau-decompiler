# Fixed and open concat call packets

Two independently compiled Luau programs differ only in the arity of the last
argument. The test supplies a proxy with observable lookup and concat hooks,
then executes original and rebuilt source. When concat throws the sentinel,
the remaining lookups and the consumer must not run.

Frozen compiler SHA-256:
`e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`

For each source, compile with `luau-compile --binary -O0 -g1 source.luau`
and the other combinations of O0/O1/O2 and g1/g2.
