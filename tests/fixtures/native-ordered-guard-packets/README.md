# Native comparison guards
The inline fixture evaluates the original left call first but native LT/LE
uses reversed registers. Negation is kept separately. The control retains a
named result that is also used by the arm. Compiler SHA-256:
`e5d0cf85a846f3dd1b726ba82b9a7005fc3e344d348a62b47a4d2e7c9cff24e0`.
All six profiles compiled with the matching optimization/debug flags.
The indexed variant proves that a getter after the staged operand is still
evaluated second, even though native LT/LE receives it as its first operand.
