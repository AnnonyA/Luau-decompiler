# Wrapped iterator factory regression

These are project-authored inputs compiled by unmodified Rosetta 6
`cfbdabca80a74b7742aa39bd62483c5b6075c5ac` with
`rosetta compile INPUT --profile PROFILE --output OUTPUT`. See
`sha256.txt` for the sealed bytecode profiles.

The positive input exercises both literal VAL packets and a VAL capture
of a preceding single-result call. The resulting iterator returns a
three-value sequence with an interior nil. The three variables receiving
the factory call results also preserve its native result arity. The negative
input adds an observable debug context, so the engine must keep the
original inlined call packets and not introduce a potentially visible stack
frame. Both variants compare complete native output when the VM is available.

References: Luau `9d7748a4`, `LOP_GETIMPORT`, `LOP_NEWCLOSURE` and
`LOP_CAPTURE` in the VM; Tovek `77edf387`'s distinction between by-value
and by-reference captures. This engine pass is independently implemented.
