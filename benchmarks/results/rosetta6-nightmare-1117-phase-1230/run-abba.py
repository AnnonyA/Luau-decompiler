import hashlib,json,os,pathlib,subprocess,time
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
engines={'A':r/'deep-branches-regressions/dist/cli.js','B':r/'return-rewrite-allocation/dist/cli.js'}
inputs={'1117':next((r/'evidence/generated-opt-1117-2-0710/candidate').glob('input-*')),
        '1227':next((r/'evidence/generated-opt-1227-2-0650/candidate').glob('input-*'))}
env={k:v for k,v in os.environ.items() if k!='LUAU_DECOMPILE_OPTS'}
def digest(data):return hashlib.sha256(data).hexdigest()
rows=[]
for name,order in [('1117','ABBA'),('1227','BAAB')]:
 for i,variant in enumerate(order):
  f=p/f'{name}-{i}-{variant}.lua';e=p/f'{name}-{i}-{variant}.stderr'
  start=time.monotonic()
  with f.open('wb') as out,e.open('wb') as err:
   proc=subprocess.Popen(['timeout','-s','KILL','30','node',str(engines[variant]),'decompile',str(inputs[name])],stdout=out,stderr=err,env=env)
   _,status,u=os.wait4(proc.pid,0)
  proc.returncode=os.waitstatus_to_exitcode(status)
  data=f.read_bytes()
  first,_,rest=data.partition(b'\n')
  row=dict(input=name,variant=variant,round=i+1,input_sha256=digest(inputs[name].read_bytes()),
    output_sha256=digest(rest if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first else data),
    status=proc.returncode,wall_s=round(time.monotonic()-start,3),cpu_s=round(u.ru_utime+u.ru_stime,3),rss_kib=u.ru_maxrss)
  rows.append(row);print(json.dumps(row),flush=True)
  (p/'runs.json').write_text(json.dumps(rows,indent=2)+'\n')
