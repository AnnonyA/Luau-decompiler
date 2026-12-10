import collections,json,re
from pathlib import Path
p=Path(__file__).resolve().parents[1]
r=json.loads((p/'official-48222859033/luvex-nightmare.json').read_text())
case=next(s for s in r['sections'] if s['id']=='cases')
old={(t['name'],k) for t in case['tests'] for k,v in (t.get('details') or {}).items() if v=='timeout'}
base='b7f2c4f4e4939221ada22e227780e1776b082252'
candidates={'1010':'404ce4eb53ad13dc142babb16f4e651ae64c20c8','1030':'404ce4eb53ad13dc142babb16f4e651ae64c20c8',
'1120':'9a4be25bb654772014959046d5b27b14f962d2c3','1130':'9a4be25bb654772014959046d5b27b14f962d2c3'}
latest='dd982b2b43208515c9262e3c8ff825b6b238aa72'
def outcome(file):
 j=json.loads(file.read_text())
 assert j['cases']==1
 d=j['totals'].get('luvex',{})
 assert sum(d.values())==1,(file,d)
 return {'status':next(iter(d)), 'failures':j['failures'].get('luvex',[]), 'profiles':j['profiles']}
ledger={}
for c in sorted(p.glob('cases-timeouts-*/*/candidate/verdict.json')):
 parent=c.parents[1]
 n=parent.name.split('--',1)[0]
 b=parent.parent.name.removeprefix('cases-timeouts-')
 a=outcome(parent/'official/verdict.json'); v=outcome(c)
 assert a['profiles']==v['profiles'] and len(v['profiles'])==1
 profile=v['profiles'][0]; key=(n,profile)
 if key not in old: continue
 assert key not in ledger,key
 h=parent/'input.sha256'
 hashes={};verified=h.exists() and 'UNVERIFIED' not in h.read_text()
 if verified:
  for row in h.read_text().splitlines():
   cells=row.split()
   assert re.fullmatch('[0-9a-f]{64}',cells[0])
   if cells[-1].isdigit(): hashes[cells[0]]=int(cells[-1])
   else: hashes[cells[0]]=1
  assert hashes
 ledger[key]={'case':n,'profile':profile,'batch':b,'baseline_engine':base,'candidate_engine':candidates.get(b,latest),
   'inputs_equal':verified,'input_hash_multiplicities':hashes,
   'baseline':a,'candidate':v}
data={'source_official_run':'48222859033','rosetta':'cfbdabca80a74b7742aa39bd62483c5b6075c5ac',
  'score_remains':'306/739','scope':'selected local serial replays, not an official tier',
  'counts':dict(collections.Counter(v['baseline']['status']+':'+v['candidate']['status'] for v in ledger.values())),
  'unreviewed':[dict(case=n,profile=pro) for n,pro in sorted(old-set(ledger))],'rows':list(ledger.values()),
  'deep_branches_followup':{'engine':latest,'status':'pass',
   'input_sha256':'4335fc26ef2cf11f431c06800a55639ac7de43809317194ed5529ff4f69e17d8',
   'evidence':'https://github.com/AnnonyA/Luau-decompiler/issues/105#issuecomment-7584607660'}}
print(json.dumps(data,indent=2))
