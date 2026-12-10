import concurrent.futures, hashlib, json, os, pathlib, subprocess, time
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
engines={"old":r/"official-b7f2c4f/dist/cli.js","new":r/"gauntlet-lazy-tables/dist/cli.js"}
env=os.environ.copy(); env.pop('LUAU_DECOMPILE_OPTS',None)
env['RAYON_NUM_THREADS']='1'
cases=[("25115","0310"),("25860","0330"),("25879","0330"),("22362","0430"),("22744","0430"),("23248","0430"),("21830","0310"),("25398","0310"),("25940","0330")]
paths={n:next((r/'evidence'/f'gauntlet-opt-{n}-{ts}'/'candidate').glob('input-*')) for n,ts in cases}
hashes={n:hashlib.sha256(path.read_bytes()).hexdigest() for n,path in paths.items()}
def run(phase,n,engine):
    out=p/f'{phase}-{n}.lua'
    err=p/f'{phase}-{n}.stderr'
    before=time.monotonic()
    with out.open('wb') as f,err.open('wb') as e:
        try:
            result=subprocess.run(['node',str(engines[engine]),'decompile',str(paths[n])],stdout=f,stderr=e,env=env,timeout=30)
            verdict=result.returncode
        except subprocess.TimeoutExpired:
            verdict='timeout'
    elapsed=round(time.monotonic()-before,4)
    data=out.read_bytes()
    first,newline,rest=data.partition(b'\n')
    if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first:
        data=rest
    return {'case':n,'input_sha256':hashes[n],'exit':verdict,'elapsed_s':elapsed,'stdout_sha256':hashlib.sha256(data).hexdigest()}
import threading
out={}
for name,engine,order in [
 ('old-first','old',cases), ('new-first','new',list(reversed(cases))),
 ('new-second','new',cases), ('old-second','old',list(reversed(cases)))
]:
    barrier=threading.Barrier(9)
    def worker(pair):
        barrier.wait()
        return run(name,pair[0],engine)
    with concurrent.futures.ThreadPoolExecutor(9) as pool:
        phase=list(pool.map(worker,order))
    out[name]=phase
    (p/'diagnostic.json').write_text(json.dumps(out,indent=2)+'\n')
    print(name,[(x['case'],x['exit'],x['elapsed_s']) for x in phase],flush=True)
for engine,phases in [('old',('old-first','old-second')),('new',('new-first','new-second'))]:
    unmatched=sorted({j['case'] for phase in phases for j in out[phase] if j['exit']!=0})
    if unmatched:
        name=f'{engine}-serial-control'
        out[name]=[run(name,n,engine) for n in unmatched]
        print(name,[(x['case'],x['exit'],x['elapsed_s']) for x in out[name]],flush=True)
(p/'diagnostic.json').write_text(json.dumps(out,indent=2)+'\n')
