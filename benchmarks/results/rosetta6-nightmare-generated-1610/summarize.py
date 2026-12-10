"""List stock test pairs only when both reports and identical input bytes exist."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent

def read_run(d):
    report = json.loads((d / 'verdict.json').read_text())
    totals = report['totals']['luvex']
    assert report['cases'] == 1 and sum(totals.values()) == 1
    return {'profile': report['profiles'][0], 'status': next(iter(totals)),
            'failures': report['failures'].get('luvex', []),
            'cpu_ms': report.get('quality', {}).get('by_decompiler', {}).get('luvex', {}).get('cpu_ms_total')}

rows = []
for pair in sorted(root.glob('*--*')):
    a, b = pair / 'official', pair / 'candidate'
    if not all((d / 'verdict.json').is_file() for d in (a, b)):
        continue
    inp_a, inp_b = [list(d.glob('input-*')) for d in (a, b)]
    assert len(inp_a) == len(inp_b) == 1, pair
    blob_a, blob_b = inp_a[0].read_bytes(), inp_b[0].read_bytes()
    assert blob_a == blob_b, pair
    before, after = read_run(a), read_run(b)
    assert before['profile'] == after['profile'] == pair.name.split('--', 1)[1], pair
    rows.append({'case': 'nasty' + pair.name.split('--', 1)[0], 'profile': before['profile'],
                 'bytes': len(blob_a), 'input_sha256': hashlib.sha256(blob_a).hexdigest(),
                 'baseline': before, 'candidate': after})
print(json.dumps(rows, indent=2))
