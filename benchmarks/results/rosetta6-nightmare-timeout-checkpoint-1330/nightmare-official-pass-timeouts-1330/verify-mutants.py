"""Check that the stock mutation dump has the report's origin and operator order."""
import hashlib
import json
import sys
from pathlib import Path

out = Path(sys.argv[1])
here = Path(__file__).resolve().parent
report = json.loads((here.parent / 'official-48222859033/luvex-nightmare.json').read_text())
section = next(s for s in report['sections'] if s['id'] == 'mutants')
assert 'pool 1ae70a5a, mutator m1' in section['about']
about = {r['name']: r['about'] for r in section['tests']}
names = sorted({r['case'] for r in json.loads((here / 'index.json').read_text())['rows'] if r['section'] == 'mutants'})
for name in names:
    src = (out / (name + '.luau')).read_bytes()
    expect = '-- rosetta mutant ' + about[name]
    assert src.splitlines()[0].decode() == expect, (name, expect)
    print(hashlib.sha256(src).hexdigest(), name)
