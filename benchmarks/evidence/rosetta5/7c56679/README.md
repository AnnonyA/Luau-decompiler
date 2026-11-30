# Official Rosetta 5 starting evidence

- Engine: `7c56679b86bca1de326f5771fbc3f523557469a5` (storage commit is separate).
- Rosetta revision: `5806735e41e6ecfe236991bc06bffabb35459dd7`, Luau `0.747`.
- Runner: Node `v22.23.5`, four Rayon workers; Full and Quick run on one runner sequentially.
- Original [GitHub Actions run](https://github.com/AnnonyA/Luau-decompiler/actions/runs/46394397029) and artifact ID 15371045117.
- Profiles: `O0g1,O1g1,O2g1,O0g2,O1g2,O2g2`.
- [Full](full.json): 12,438/12,462, 24 mismatches, no timeouts. Suite `16300d0b4cefd55f`. SHA-256 `1c169b9a83a541f10357c5cc3c1e1f624f80c6445af414be3f8b078db406e14e`.
- [Quick](quick.json): 1,062/1,062. Suite `129598ee2db56d2e`. SHA-256 `73deaa065e6641ded3f591d0fdaa3668d78ba98de4163c0675b1647e15e0621a`.

These are unmodified official reports for the starting engine, not for the later merge candidate.
