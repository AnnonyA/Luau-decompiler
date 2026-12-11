import json, statistics
from pathlib import Path
o = Path(__file__).resolve().parent
prior = o.parent / 'mutants-0650' / 'timeout-inventory.json'
inventory = json.loads(prior.read_text())
results = json.loads((o/'results.json').read_text())
plan = {tuple(line.split()) for line in (o/'pairs.tsv').read_text().splitlines()}
key = lambda x: (x['case'],x['profile'])
assert len(inventory) == len({key(x) for x in inventory}) == 78
assert len(plan) == len(results) == 12 and {key(x) for x in results} == plan
lookup = {key(x): x for x in inventory}
for x in results:
    row = lookup[key(x)]
    assert not row.get('previous_verified_pass') and not row.get('latest_pair')
    row['latest_pair'] = {k:x[k] for k in ('input_sha256','baseline','candidate')}
(o/'timeout-inventory.json').write_text(json.dumps(inventory,indent=2)+'\n')
reviewed = [x for x in inventory if x.get('previous_verified_pass') or x.get('latest_pair')]
print(len(reviewed), sum(x['profile']=='O0g2+x6+o2' for x in reviewed))
for s in ('baseline','candidate'):
    print(s, [x[s]['status'] for x in results], statistics.median([x[s]['cpu_ms'] for x in results if x[s]['cpu_ms'] is not None]))
