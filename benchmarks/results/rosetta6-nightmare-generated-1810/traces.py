import json
from pathlib import Path
p=Path(__file__).resolve().parent
results=json.loads((p/'results.json').read_text())
assert len(results)==6
for row in results:
 case,profile=row['case'],row['profile']
 d=p/(case.removeprefix('nasty')+'--'+profile)
 canonical=None
 for engine,key in [('official','baseline'),('candidate','candidate')]:
  if row[key]['status'] not in {'mismatch','recompile_failed'}: continue
  f,=list((d/engine/'details'/'luvex').glob('*'))
  want=(f/'want.txt').read_bytes()
  if canonical is None: canonical=want
  else: assert want==canonical
  if (f/'got.txt').exists(): (d/(engine+'-observed.txt')).write_bytes((f/'got.txt').read_bytes())
  (d/(engine+'-detail.txt')).write_bytes((f/'detail.txt').read_bytes())
 if canonical is not None:
  (d/'expected.txt').write_bytes(canonical)
