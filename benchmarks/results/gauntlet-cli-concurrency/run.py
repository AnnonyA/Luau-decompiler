import concurrent.futures, hashlib, json, os, pathlib, subprocess, time
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
cli=r/'gauntlet-lazy-tables/dist/cli.js'
env=os.environ.copy(); env.pop('LUAU_DECOMPILE_OPTS',None)
env['RAYON_NUM_THREADS']='1'
cases=[('25115','0310'),('25860','0330'),('25879','0330'),('22362','0430'),('22744','0430'),('23248','0430')]
paths={n:next((r/'evidence'/f'gauntlet-opt-{n}-{ts}'/'candidate').glob('input-*')) for n,ts in cases}
hashes={n:hashlib.sha256(path.read_bytes()).hexdigest() for n,path in paths.items()}
def run(phase,n):
    out=p/f'{phase}-{n}.lua'
    err=p/f'{phase}-{n}.stderr'
    before=time.monotonic()
    with out.open('wb') as f,err.open('wb') as e:
        try:
            result=subprocess.run(['node',str(cli),'decompile',str(paths[n])],stdout=f,stderr=e,env=env,timeout=30)
            verdict=result.returncode
        except subprocess.TimeoutExpired:
            verdict='timeout'
    elapsed=round(time.monotonic()-before,4)
    data=out.read_bytes()
    first,newline,rest=data.partition(b'\n')
    if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first:
        data=rest
    return {'case':n,'input_sha256':hashes[n],'exit':verdict,'elapsed_s':elapsed,'stdout_sha256':hashlib.sha256(data).hexdigest()}
out={}
for name,workers,order in [('serial-a',1,cases),('concurrent',6,cases),('serial-b',1,list(reversed(cases)))]:
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        out[name]=list(pool.map(lambda pair: run(name,pair[0]),order))
    (p/'diagnostic.json').write_text(json.dumps(out,indent=2)+'\n')
    print(name,[(row['case'],row['exit'],row['elapsed_s']) for row in out[name]],flush=True)
