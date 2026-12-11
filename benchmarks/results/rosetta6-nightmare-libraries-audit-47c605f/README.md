# Rosetta 6 Nightmare: Libraries-only audit

Measured engine: 47c605f7dbd2c631f5fff95b942ad85cebbc7330
(tree 88c77fe2f28b7b2fcf1085b09f638f96ea58c4cf).
Rosetta: cfbdabca80a74b7742aa39bd62483c5b6075c5ac, unmodified.
All 16 libraries and six official Nightmare profiles were checked serially
using the pinned stock adapter. Before decompiling, the capture wrapper
requires SHA-256 and byte-for-byte equality with the archived input.

- 96 rows: 58 passed, 38 originals unusable, zero eligible failures.
- 57/57 on the historical official-comparable set, versus 55/57
  in the previous serial audit on 5d5b600. No previously passing row lost.
- md5/O0g2+x6+o2 also passed and was historically unusable in official CI;
  it is included in the local 58/58 but not in the comparable 57/57.
- All six previously rejected O0g2+x6+o2 profiles pass on this same tree:
  Bump, Fun, Lume, Promise, t, and Tween.

Each library JSON contains the six stock reports, keyed by profile. The
cohort summary records eligibility, verdict, and SHA-256 where applicable.
This does not replace the complete Nightmare score of 343/740 (46.35%).
