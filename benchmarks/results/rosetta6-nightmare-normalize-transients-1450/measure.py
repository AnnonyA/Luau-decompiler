import fcntl,hashlib,json,os,re,signal,subprocess,time
from pathlib import Path
o=Path(__file__).resolve().parent;r=o.parents[1]
sets={
'439':('mutants-pathfinding-o0g2-1430/mut1-439--O0g2+x6+o2','46137aadd831153a0b6307d89383f3848a2cda6f037e21fdc3b856c03d03016f'),
'819':('mutants-pathfinding-o0g2-1410/mut1-819--O0g2+x6+o2','af34dfcf29bb6b34d4e96ec88ffe792d4a6db5486281e2cb16e03c852e9ce042'),
'707':('mutants-pathfinding-o0g2-1350/mut1-707--O0g2+x6+o2','8c64595ed8bd4be550b9d652c3a477abb21ed98e1cdab69586fc9dffaa9c05ca'),
'1117':('generated-opt-1117-2-0710','a9a2f415e7d8d037425d0010524a27ad46c4cb5090c2795911097d5916b605cd')}
engines={'base':'deep-branches-regressions','pilot':'normalize-transients-pilot'}
env=os.environ.copy();env.pop('LUAU_DECOMPILE_OPTS',None)
heading=re.compile(br'\A-- \[\[ annonya\.github\.io \]\][^\n]*decompiled at[^\n]*\n')
rows=[]
with (r/'replay.lock').open('w') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX)
 for i,(name,(relative,h)) in enumerate(sets.items()):
  frozen,=list((r/'evidence'/relative/'candidate').glob('input-*'))
  assert hashlib.sha256(frozen.read_bytes()).hexdigest()==h
  previous=None
  for j,side in enumerate(('base','pilot','pilot','base') if i%2==0 else ('pilot','base','base','pilot')):
   output=o/(name+'-'+str(j)+'.out')
   errors=o/(name+'-'+str(j)+'.err')
   start=time.monotonic()
   with output.open('wb') as out,errors.open('wb') as err:
    proc=subprocess.Popen(['node',str(r/engines[side]/'dist/cli.js'),'decompile',str(frozen)],stdout=out,stderr=err,env=env)
   killed=False
   while True:
    pid,status,ru=os.wait4(proc.pid,os.WNOHANG)
    elapsed=time.monotonic()-start
    if pid: break
    if elapsed>=30 and not killed:
     try: os.kill(proc.pid,signal.SIGKILL)
     except ProcessLookupError: pass
     else: killed=True
    time.sleep(.015)
   proc.returncode=os.waitstatus_to_exitcode(status)
   data,count=heading.subn(b'',output.read_bytes(),count=1)
   assert proc.returncode==0 and not killed and count==1 and data,(name,side,proc.returncode)
   if previous is not None: assert data==previous,(name,side)
   previous=data
   row=dict(case=name,side=side,input_sha256=h,output_sha256=hashlib.sha256(data).hexdigest(),
            wall_s=elapsed,cpu_s=ru.ru_utime+ru.ru_stime,peak_rss_kib=ru.ru_maxrss)
   rows.append(row);(o/'rows.json').write_text(json.dumps(rows,indent=2)+'\n')
   print(row,flush=True)
