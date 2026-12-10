import fcntl, hashlib, json, os, re, resource, subprocess, time
from pathlib import Path
o=Path(__file__).resolve().parent
r=o.parents[1]
inp,=list((r/'evidence/mutants-pathfinding-o0g2-1350/mut1-707--O0g2+x6+o2/candidate').glob('input-*'))
assert hashlib.sha256(inp.read_bytes()).hexdigest()==(o/'input.sha256').read_text().strip()
env=os.environ.copy()
env.pop('LUAU_DECOMPILE_OPTS',None)
header=re.compile(br'\A-- \[\[ annonya\.github\.io \]\][^\n]*decompiled at[^\n]*\n')
summary={}
with (r/'replay.lock').open('w') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX)
 for side,engine in [('base',r/'deep-branches-regressions'),('phases',o/'probe')]:
  cmd=['timeout','-s','KILL','31','node',str(engine/'dist/cli.js'),'decompile',str(inp)]
  start=time.monotonic(); before=resource.getrusage(resource.RUSAGE_CHILDREN)
  p=subprocess.run(cmd,capture_output=True,env=env)
  after=resource.getrusage(resource.RUSAGE_CHILDREN)
  summary[side]={'elapsed_s':time.monotonic()-start,'cpu_user_s':after.ru_utime-before.ru_utime,'cpu_system_s':after.ru_stime-before.ru_stime}
  (o/(side+'.jsonl')).write_bytes(p.stderr)
  p.check_returncode()
  raw,n=header.subn(b'',p.stdout,count=1)
  assert n==1,side
  (o/(side+'.lua')).write_bytes(raw)
  summary[side]['output_sha256']=hashlib.sha256(raw).hexdigest()
assert (o/'base.lua').read_bytes()==(o/'phases.lua').read_bytes()
(o/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(summary))
