from pathlib import Path
from collections import defaultdict
import json
o=Path(__file__).resolve().parent
runs=json.loads((o/'runs.json').read_text())
meta=json.loads((o/'meta.json').read_text())
assert [(b['engine'],b['width']) for b in runs]==[tuple(p) for p in meta['plan']]
groups=defaultdict(list)
for b in runs:
 rows=b['rows']
 assert len(rows)==len(meta['inputs'])==9
 assert {x['case']:x['input_sha256'] for x in rows}==meta['inputs']
 assert all(x['affinity']==meta['logical_affinity_tested'] for x in rows)
 finished=sum(x['complete'] for x in rows)
 deadline=[dict(case=x['case'], elapsed_s=x['elapsed_s'],actual_cpu_s=x['cpu_user_s']+x['cpu_system_s'])
           for x in rows if x['deadline_kill_requested']]
 groups[f"{b['engine']}_{b['width']}"].append({
  'finished':finished,'deadline':deadline,'other_nonfinishes':[x['case'] for x in rows if not x['complete'] and not x['deadline_kill_requested']],
  'batch_wall_s':b['elapsed_s'],'child_cpu_sum_s':sum(x['cpu_user_s']+x['cpu_system_s'] for x in rows)})
print(json.dumps(groups,indent=2))
