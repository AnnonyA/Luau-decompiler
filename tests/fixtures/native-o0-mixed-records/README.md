# O0 record with a closure field and a global lookup
The positive record reserves its layout before allocating the closure.
The control allocates a separate authored helper before the record. Compile
with `luau-compile --binary -O0 -g1 mixed.luau`, the other g2 profile and
the early source, compiler SHA-256
`e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
