import collections, fcntl, hashlib, json, os, re, signal, subprocess, time
from pathlib import Path
o=Path(__file__).resolve().parent
r=o.parents[1]
specs={}
for mark in ('1350','1410','1430'):
 base=r/'evidence'/('mutants-pathfinding-o0g2-'+mark)
 for row in json.loads((base/'results.json').read_text()):
  name=row['case']
  assert name not in specs
  d=base/(name+'--'+row['profile'])
  b,c=(next((d/s).glob('input-*')) for s in ('official','candidate'))
  assert b.read_bytes()==c.read_bytes() and hashlib.sha256(c.read_bytes()).hexdigest()==row['input_sha256']
  specs[name]=(c,row['input_sha256'])
names=['mut1-'+str(n) for n in (82,247,439,447,489,599,661,707,819)]
affinity_before=sorted(os.sched_getaffinity(0))
assert len(affinity_before)>=4,affinity_before
affinity=affinity_before[:4]
os.sched_setaffinity(0,affinity)
assert sorted(os.sched_getaffinity(0))==affinity
env=os.environ.copy()
env.pop('LUAU_DECOMPILE_OPTS',None)
node=subprocess.check_output(['node','--version'],env=env,text=True).strip()
header=re.compile(br'\A-- \[\[ annonya\.github\.io \]\][^\n]*decompiled at[^\n]*\n')
engines={'baseline':'official-b7f2c4f','candidate':'deep-branches-regressions'}
plan=[('baseline',4),('candidate',9),('candidate',4),('baseline',9),
      ('baseline',9),('candidate',4),('candidate',9),('baseline',4)]
meta={'node':node,'logical_affinity_original':affinity_before,'logical_affinity_tested':affinity,
      'deadline_s':30,'inputs':{n:specs[n][1] for n in names},'plan':plan}
(o/'meta.json').write_text(json.dumps(meta,indent=2)+'\n')
reports=[]
output_digests={}
def run_batch(side,width,index):
 d=o/f'{index+1:02}-{side}-{width}'; d.mkdir(exist_ok=True)
 pending=collections.deque(names if index<4 else reversed(names))
 active={}
 batch_start=time.monotonic()
 results=[]
 def launch(name):
  pth,sha=specs[name]
  with (d/(name+'.out')).open('wb') as out, (d/(name+'.err')).open('wb') as err:
   started=time.monotonic()
   proc=subprocess.Popen(['node',str(r/engines[side]/'dist/cli.js'),'decompile',str(pth)],stdout=out,stderr=err,env=env)
  # A child and all it spawns inherit the exact four-CPU allowed set.
  try:
   allowed=sorted(os.sched_getaffinity(proc.pid))
  except ProcessLookupError:
   allowed=None
  active[proc.pid]=(name,proc,started,False,allowed)
 try:
  while pending or active:
   while pending and len(active)<width:
    launch(pending.popleft())
   for pid,(name,proc,started,killed,allowed) in list(active.items()):
    child,status,ru=os.wait4(pid,os.WNOHANG)
    now=time.monotonic()
    if not child:
     if not killed and now-started>=30:
      try:
       os.kill(pid,signal.SIGKILL)
      except ProcessLookupError:
       pass
      else:
       active[pid]=(name,proc,started,True,allowed)
     continue
    del active[pid]
    proc.returncode=os.waitstatus_to_exitcode(status)
    stdout=(d/(name+'.out')).read_bytes()
    stderr=(d/(name+'.err')).read_text(errors='replace')
    data,n=header.subn(b'',stdout,count=1)
    complete=proc.returncode==0 and now-started<=30.03 and n==1 and bool(data.strip())
    digest=hashlib.sha256(data).hexdigest() if complete else None
    if complete:
     key=(side,name)
     if key in output_digests:
      assert output_digests[key]==digest,key
     else: output_digests[key]=digest
    results.append({'case':name,'input_sha256':specs[name][1],'affinity':allowed,'launch_offset_s':started-batch_start,
      'elapsed_s':now-started,'cpu_user_s':ru.ru_utime,'cpu_system_s':ru.ru_stime,'peak_rss_kib':ru.ru_maxrss,
      'returncode':proc.returncode,'deadline_kill_requested':killed,'complete':complete,
      'output_sha256':digest,'stderr_summary':stderr.splitlines()[-3:]})
   if active:
    time.sleep(.01)
 finally:
  for pid,(name,proc,started,killed,allowed) in active.items():
   proc.kill()
   proc.wait()
 return {'engine':side,'width':width,'elapsed_s':time.monotonic()-batch_start,'rows':sorted(results,key=lambda x:x['case'])}

with (r/'replay.lock').open('w') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX)
 for i,(side,width) in enumerate(plan):
  b=run_batch(side,width,i)
  assert all(x['affinity']==affinity for x in b['rows'])
  reports.append(b)
  (o/'runs.json').write_text(json.dumps(reports,indent=2)+'\n')
  print(i+1,side,width,sum(x['complete'] for x in b['rows']),sum(x['deadline_kill_requested'] for x in b['rows']), flush=True)
