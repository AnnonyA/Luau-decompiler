# Rosetta 6 Nightmare: three serial Gauntlet replays

Official-run engine: b7f2c4f4e4939221ada22e227780e1776b082252. Candidate engine: e2cb00474bf04743dd2e8495117249494d7f6727. Stock Rosetta cfbdabca80a74b7742aa39bd62483c5b6075c5ac, fuzz grammar nasty, one seed per command, profile O0g1+x7+o1, unchanged stock adapter and limits. Inputs captured at adapter entry compare byte for byte across engines; see each bytecode.sha256.

Both sides pass 25788 and 25940. In 25639 both sides emit code and recompile, but print 0 of 74 lines: select receives a string instead of a numeric index. None reproduce their former official timeout in this serial setup. These are focused replays, not a Nightmare score or a performance comparison.
