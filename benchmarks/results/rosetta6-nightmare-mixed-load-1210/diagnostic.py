import hashlib,json,os,pathlib,subprocess,time,signal,sys
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
cases=['generated-opt-'+s for s in ('1017-1-0650','1073-4-0650','1079-5-0650','1117-2-0710','1137-5-0710','1185-6-0710','1227-2-0650','1697-3-0650')]
sources=[(s,next((r/'evidence'/s/'candidate').glob('input-*'))) for s in cases]
sources.append(('deep_branches',next((r/'evidence/cases-timeouts-1030/deep_branches/candidate').glob('input-*'))))
engine=r/'deep-branches-regressions/dist/cli.js'
env={k:v for k,v in os.environ.items() if k!='LUAU_DECOMPILE_OPTS'}
def digest(data):return hashlib.sha256(data).hexdigest()
def normalized(f):
 data=f.read_bytes()
 first,_,rest=data.partition(b'\n')
 return digest(rest if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first else data)
def run(tag,group):
 children={}
 for label,source in group:
  o,e=p/f'{tag}-{label}.lua',p/f'{tag}-{label}.stderr'
  with o.open('wb') as out,e.open('wb') as err:
   start=time.monotonic()
   child=subprocess.Popen(['node',str(engine),'decompile',str(source)],stdout=out,stderr=err,env=env)
  children[child.pid]=(child,label,start,o,e,source)
 results=[]
 while children:
  for pid,(child,label,start,o,e,source) in list(children.items()):
   ended,status,usage=os.wait4(pid,os.WNOHANG)
   elapsed=time.monotonic()-start
   expired=False
   if not ended and elapsed>=30:
    expired=True
    try: os.kill(pid,signal.SIGKILL)
    except ProcessLookupError: pass
    ended,status,usage=os.wait4(pid,0)
   if not ended: continue
   child.returncode=os.waitstatus_to_exitcode(status)
   verdict='timeout' if expired else ('ok' if child.returncode==0 else 'error')
   row=dict(label=label,variant=tag,input_sha256=digest(source.read_bytes()),input_bytes=source.stat().st_size,
      result=verdict,returncode=child.returncode,wall_s=round(elapsed,3),cpu_s=round(usage.ru_utime+usage.ru_stime,3),peak_rss_kib=usage.ru_maxrss,
      output_sha256=normalized(o) if verdict=='ok' else None,stderr=e.read_text(errors='replace')[-300:])
   results.append(row)
   print(json.dumps(row),flush=True)
   del children[pid]
  time.sleep(.02)
 return results
modes=sys.argv[1:] or ['three','nine','nine']
assert all(m in ('three','nine') for m in modes)
jd=dict(engine='dd982b2b43208515c9262e3c8ff825b6b238aa72',node=subprocess.check_output(['node','-v'],text=True).strip(),
       cpus=sorted(os.sched_getaffinity(0)),deadline_s=30,pinned=False,rows=[])
for index,mode in enumerate(modes,1):
 size=3 if mode=='three' else 9
 for a in range(0,len(sources),size):
  jd['rows'].extend(run(f'{mode}-{index}',sources[a:a+size]))
 (p/'runs.json').write_text(json.dumps(jd,indent=2)+'\n')
