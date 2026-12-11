# deep_branches O1: fixed-input reader and reconstruction pilot

Parent 69c9557163048764454cf76d55a0b07a3ff20d6e. Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac.
Only deep_branches/O1g2+x6+o3 was tested, since the original engine rejected it for instructions.
Input SHA-256 1b1dbb16ad24d1e8ec636845086489ca70ea204935dc9db646380bef7ea4cbd2.

- This candidate reuses a byte view and decodes contiguous words after checking their byte extent. It avoids copying ASTs that fail the existing optional-rewrite guard, and reduces temporary property-entry arrays in core AST walks.
- Candidate and parent direct CLI outputs match byte-for-byte after stripping only the transport header.
- AST-only pilot still timed out in a stock replay. Combined candidate passed one stock replay with unchanged limits and identical input. This is not a tier result.
- Direct CLI times of 31.229 s (parent), 28.721 s (AST-only) and 31.488 s (combined) are single observations, not a repeatable speedup or proof of causal timeout removal.
- TypeScript build passed. No broad suite or additional profiles run at the user's request.
