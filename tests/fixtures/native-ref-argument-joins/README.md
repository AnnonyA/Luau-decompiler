The frozen evaluation-order input was compiled from the MIT-licensed
[Rosetta case at cfbdabc](https://github.com/Scrensayol/rosetta/blob/cfbdabca80a74b7742aa39bd62483c5b6075c5ac/cases/evaluation_order.luau)
in the pinned suite's O0g1+x7 profile. The trace is the original VM's stdout.
The authored closed-cell control checks that a callback retains the old cell
when the physical register is reused by a different lexical binding.
