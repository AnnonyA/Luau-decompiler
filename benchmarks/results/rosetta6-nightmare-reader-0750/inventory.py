"""Inventory stock official reader refusals and explicitly verified local replays."""
import collections, hashlib, json, re
from pathlib import Path
root=Path(__file__).resolve().parent
raw=(root.parent/'official-48222859033/luvex-nightmare.json').read_bytes()
assert hashlib.sha256(raw).hexdigest()=="7f56b216c51beef83a83690a791b3d1e4d8f0bb5a4c1498fbd4ddc28d56cde0f"
doc=json.loads(raw)
rows={}
for sec in doc['sections']:
    for t in sec['tests']:
        for profile,msg in t.get('details',{}).items():
            m=re.search(r'unsupported \(exit 1\): (.*?) (\d+) exceeds limit (\d+)',msg)
            if m:
                k=(sec['id'],t['name'],profile)
                assert k not in rows
                rows[k]=dict(section=k[0],case=k[1],profile=k[2],official_detail=msg,resource=m[1],reported=int(m[2]),limit=int(m[3]))
assert len(rows)==64 and sum('unsupported' in v for s in doc['sections'] for t in s['tests'] for v in t.get('details',{}).values())==64
profile='O0g2+x6+o2'
def note(section,cases,kind,commit,comment):
    for name in cases.split():
        rows[section,name,profile]['prior_verified']=dict(status=kind,engine=commit,issue_comment=comment)
note('libraries','bump lume t tween','pass','5d5b600ce39c91fb5ae8d7e303b92d7f54900a70',7566742107)
note('libraries','fun promise','over_current_engine_instruction_cap','5d5b600ce39c91fb5ae8d7e303b92d7f54900a70',7568923528)
note('gauntlet','seed21830','pass','5d5b600ce39c91fb5ae8d7e303b92d7f54900a70',7569784028)
note('gauntlet','nasty25429','pass','c4871599a15120dab3bee28e2ae6b562df2ee194',7570176946)
note('gauntlet','nasty25114 nasty23851','pass','c4871599a15120dab3bee28e2ae6b562df2ee194',7570605972)
note('gauntlet','nasty23359 nasty22362 nasty25245','over_current_engine_instruction_cap','c4871599a15120dab3bee28e2ae6b562df2ee194',7571008501)
note('generated','nasty1557 nasty1073 nasty1753 nasty1969','over_current_engine_instruction_cap','404ce4e',7579214779)
for l in (root/'pairs.tsv').read_text().splitlines():
    seed,profile=l.split()
    d=root/f'{seed}--{profile}'
    a,b=[list((d/s).glob('input-*')) for s in ['official','candidate']]
    assert len(a)==len(b)==1
    x,y=a[0].read_bytes(),b[0].read_bytes()
    assert x==y
    pair=dict(input_sha256=hashlib.sha256(x).hexdigest(),bytes=len(x))
    for side in ['official','candidate']:
        report=json.loads((d/side/'verdict.json').read_text())
        totals=report['totals']['luvex']
        assert report['profiles']==[profile] and report['cases']==1 and sum(totals.values())==1
        pair[side]=dict(status=next(iter(totals)),failures=report['failures'].get('luvex',[]))
    assert pair['official']['status']=='refused'
    rows['gauntlet','nasty'+seed,profile]['latest_pair']=pair
summary=dict(resources=dict(collections.Counter(x['resource'] for x in rows.values())),sections=dict(collections.Counter(x['section'] for x in rows.values())),prior_verified=sum('prior_verified'in x for x in rows.values()),new_pairs=sum('latest_pair'in x for x in rows.values()))
(root/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(list(rows.values()),indent=2))
