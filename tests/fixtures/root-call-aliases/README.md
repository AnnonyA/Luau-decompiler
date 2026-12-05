Official Luau compiler fixtures at -O0/-O1/-O2 × -g1/-g2, hashes included.
The immutable original function is captured by closures and called repeatedly
in the root. An alias in the root preserves function identity, activation
names and all return values without making the original binding writable.
The mutable control assigns a different callable and must not use an alias.
Optimized input may already inline the original calls and is left alone.
