import hashlib,json,os,pathlib,subprocess,time
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
engines={'a':r/'official-b7f2c4f/dist/cli.js','b':r/'gauntlet-lazy-tables/dist/cli.js'}
revisions={'a':'b7f2c4f4e4939221ada22e227780e1776b082252','b':'404ce4eb53ad13dc142babb16f4e651ae64c20c8'}
cases=[('nasty1227','O2g1+x7+o3','1227-2-0650'),('nasty1185','O1g2+x6+o3','1185-6-0710')]
env=os.environ.copy()
env.pop('LUAU_DECOMPILE_OPTS',None)
env['RAYON_NUM_THREADS']='1'
allowed=sorted(os.sched_getaffinity(0))
assert len(allowed)>=2
def digest(data):return hashlib.sha256(data).hexdigest()
def outputhash(f):
 data=f.read_bytes()
 first,_,rest=data.partition(b'\n')
 return digest(rest if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first else data)
def group(tag,cores,side,reverse):
 engine=engines[side]
 procs={}
 for order,((case,profile,stamp),coreset) in enumerate(zip(reversed(cases) if reverse else cases,cores)):
  if order:time.sleep(14)
  source=next((r/'evidence'/f'generated-opt-{stamp}'/'official').glob('input-*'))
  out=p/f'{tag}-{case}.lua';err=p/f'{tag}-{case}.stderr'
  with out.open('wb') as a,err.open('wb') as b:
   start=time.monotonic()
   child=subprocess.Popen(['taskset','-c',coreset,'node',str(engine),'decompile',str(source)], stdout=a,stderr=b,env=env)
  procs[child.pid]=(child,case,profile,source,coreset,start,out,err)
 rows=[]
 while procs:
  for pid,(child,case,profile,source,coreset,start,out,err) in list(procs.items()):
   elapsed=time.monotonic()-start
   waited,status,usage=os.wait4(pid,os.WNOHANG)
   limit=False
   if not waited and elapsed>=30:
    limit=True
    child.kill()
    waited,status,usage=os.wait4(pid,0)
   if waited:
    child.returncode=os.waitstatus_to_exitcode(status)
    rows.append(dict(case=case,profile=profile,affinity=coreset,engine=revisions[side],input_sha256=digest(source.read_bytes()),elapsed_s=round(time.monotonic()-start,3),cpu_s=round(usage.ru_utime+usage.ru_stime,3),rss_peak_kib=usage.ru_maxrss,exit=child.returncode,deadline=limit,normalized_output_sha256=outputhash(out) if child.returncode==0 else None))
    del procs[pid]
  if procs:time.sleep(.04)
 return sorted(rows,key=lambda x:x['case'])
a,b=map(str,allowed[:2])
groups=[('a1',(a,a),'a',False),('b1',(a,a),'b',False),('b2',(b,b),'b',True),('a2',(b,b),'a',True)]
data=dict(engines=revisions,node=subprocess.check_output(['node','-v'],text=True).strip(),scope='local direct CLI with 14 second stagger and shared affinity, no official runner or score',groups={})
for tag,cores,side,reverse in groups:
 data['groups'][tag]=group(tag,cores,side,reverse)
 (p/'affinity.json').write_text(json.dumps(data,indent=2)+'\n')
 print(tag, [(r['case'],r['elapsed_s'],r['cpu_s'],r['exit'],r['deadline']) for r in data['groups'][tag]],flush=True)
