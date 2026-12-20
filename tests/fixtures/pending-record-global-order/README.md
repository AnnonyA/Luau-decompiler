This project-authored control compares initializing a nested record before a
callee lookup against explicitly taking the callee first. The environment's
__index both records each read and returns a value depending on its position.
Luau 0.747: `luau-compile --fflags=false -O{0,1,2} -g1 --binary source.luau`.
At 2cb8070, O1/O2 reordered the late path and returned 2 instead of 1; O0
and the intentionally early control already respected the original order.
