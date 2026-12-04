# Native method callback result packet

Project-authored Luau files compiled with stock Rosetta 6
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac` using
`rosetta compile INPUT --profile PROFILE --output OUTPUT`. The bytecode files
are sealed in `sha256.txt`.

- `array` uses two independently created result tables and mutable counters.
- `distinct` has a second, similar-looking callback that selects digits. It must
  not be replaced by the shared word collector.
- `inspect` introduces observable stack inspection, so the proof does not add
  a function call boundary.

Tests compare complete native output and, for the first two inputs, the
ordered native function and capture types after recompilation.
