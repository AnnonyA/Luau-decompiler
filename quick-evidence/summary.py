import json,sys
from collections import defaultdict,Counter
from pathlib import Path
data=[json.loads(s) for s in Path(sys.argv[1]).read_text().splitlines()]
groups=defaultdict(list)
families=Counter()
for r in data:
    for key in ["all",r["section"],r["profile"]]: groups[key].append(r["similarity"])
    for side in ("extra","missing"):
        for k,v in r[side].items(): families[k]+=100*v/(r["source_tokens"]+r["output_tokens"])/len(data)
print("Groups", {k:[len(rows),round(sum(rows)/len(rows),5)] for k,rows in groups.items()})
print("Loss in points by token location",dict(families.most_common()))
for r in sorted(data,key=lambda r:r["similarity"])[:16]:
    print(r["name"],r["profile"],round(r["similarity"],2),r["source_tokens"],r["output_tokens"])
print("COMPLETE", len(data))
