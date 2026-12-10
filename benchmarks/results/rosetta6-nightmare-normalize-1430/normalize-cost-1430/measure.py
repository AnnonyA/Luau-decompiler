import fcntl, hashlib, json, os, re, resource, subprocess, time
from pathlib import Path
o=Path(__file__).resolve().parent
r=o.parents[1]
cases={
 'mut1-707': (r/'evidence/mutants-pathfinding-o0g2-1350/mut1-707--O0g2+x6+o2/candidate','8c64595ed8bd4be550b9d652c3a477abb21ed98e1cdab69586fc9dffaa9c05ca'),
 'nasty1117': (r/'evidence/generated-opt-1117-2-0710/candidate','a9a2f415e7d8d037425d0010524a27ad46c4cb5090c2795911097d5916b605cd'),
}
env=os.environ.copy()
env.pop('LUAU_DECOMPILE_OPTS',None)
header=re.compile(br'\A-- \[\[ annonya\.github\.io \]\][^\n]*decompiled at[^\n]*\n')
with (r/'replay.lock').open('w') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX)
 for name,(d,h) in cases.items():
  inp,=list(d.glob('input-*'))
  assert hashlib.sha256(inp.read_bytes()).hexdigest()==h
  out=o/name;out.mkdir(exist_ok=True)
  summary={'input_sha256':h}
  for side,engine in [('base',r/'deep-branches-regressions'),('probe',o/'probe')]:
   cmd=['timeout','-s','KILL','31','node',str(engine/'dist/cli.js'),'decompile',str(inp)]
   start=time.monotonic(); before=resource.getrusage(resource.RUSAGE_CHILDREN)
   p=subprocess.run(cmd,capture_output=True,env=env)
   after=resource.getrusage(resource.RUSAGE_CHILDREN)
   summary[side]={'elapsed_s':time.monotonic()-start,'cpu_user_s':after.ru_utime-before.ru_utime,'cpu_system_s':after.ru_stime-before.ru_stime}
   (out/(side+'.jsonl')).write_bytes(p.stderr)
   p.check_returncode()
   raw,n=header.subn(b'',p.stdout,count=1)
   assert n==1,side
   (out/(side+'.lua')).write_bytes(raw)
   summary[side]['output_sha256']=hashlib.sha256(raw).hexdigest()
  assert (out/'base.lua').read_bytes()==(out/'probe.lua').read_bytes()
  (out/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
  print(name,json.dumps(summary),flush=True)
  print((out/'probe.jsonl').read_text(),flush=True)
