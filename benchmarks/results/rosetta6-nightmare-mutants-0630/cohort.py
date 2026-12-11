"""Summarize the covered O0g2 cohort and only time the explicit matched pairs."""
import json, statistics
from pathlib import Path
d = Path(__file__).resolve().parent
profile = 'O0g2+x6+o2'
rows = [x for x in json.loads((d/'timeout-inventory.json').read_text()) if x['profile'] == profile]
assert len(rows) == 48 and len({x['case'] for x in rows}) == 48
paired = [x['latest_pair'] for x in rows if x.get('latest_pair')]
archive = sum(x.get('previous_verified_pass',False) for x in rows)
assert archive + len(paired) == len(rows)
passed = lambda p: p['baseline']['status'] == p['candidate']['status'] == 'pass'
valid = [p for p in paired if passed(p)]
clocked = [(p['baseline']['cpu_ms'],p['candidate']['cpu_ms']) for p in valid]
assert clocked and all(a>0 and b>0 for a,b in clocked)
result = {
    'profile':profile,'inventory_total': len(rows), 'archived_exact_passes':archive,
    'explicit_pairs':len(paired),'explicit_pairs_both_pass':len(valid),
    'paired_cpu_sum_ms':{'baseline':sum(a for a,b in clocked), 'candidate':sum(b for a,b in clocked)},
    'median_paired_reduction_percent':statistics.median(100*(1-b/a) for a,b in clocked),
    'candidate_cpu_lower_pairs':sum(b<a for a,b in clocked),
    'note':'Diagnostic serial single-pass CPU, not randomized order, not hosted or official tier score. Archived passes excluded from CPU comparison.'
}
print(json.dumps(result,indent=2))
