import hashlib,json,os,pathlib,subprocess,time
p=pathlib.Path(__file__).resolve().parent
r=p.parent.parent
cases=[('1227','2-0650','O2g1+x7+o3'),('1079','5-0650','O2g1+x7+o3'),('1185','6-0710','O1g2+x6+o3')]
engines={'official':r/'gauntlet-lazy-tables/dist/cli.js','current':r/'gauntlet-table-owner-index/dist/cli.js'}
env=os.environ.copy();env.pop('LUAU_DECOMPILE_OPTS',None);env['RAYON_NUM_THREADS']='1'
status_fields=('VmRSS','VmHWM','RssAnon','RssFile')
def track(node,source,out,err):
    with out.open('wb') as f,err.open('wb') as e:
        before=time.monotonic()
        child=subprocess.Popen(['node',str(node),'decompile',str(source)],env=env,stdout=f,stderr=e)
        series=[];deadline=False
        while True:
            try:
                fields=dict((key,rest) for line in pathlib.Path(f'/proc/{child.pid}/status').read_text().splitlines()
                            if ':' in line for key,rest in [line.split(':',1)])
                series.append([round(time.monotonic()-before,3),*[int(fields[k].split()[0]) if k in fields else None for k in status_fields]])
            except FileNotFoundError: pass
            pid,status,usage=os.wait4(child.pid,os.WNOHANG)
            if pid==child.pid: break
            if time.monotonic()-before>=30:
                deadline=True;child.kill()
                _,status,usage=os.wait4(child.pid,0)
                break
            time.sleep(.20)
        child.returncode=os.waitstatus_to_exitcode(status)
        elapsed=round(time.monotonic()-before,3)
    content=out.read_bytes()
    first,_,rest=content.partition(b'\n')
    if first.startswith(b'-- [[ annonya.github.io ]]') and b'decompiled at' in first: content=rest
    return {'input_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'stdout_sha256':hashlib.sha256(content).hexdigest(),
            'exit':child.returncode,'deadline':deadline,'elapsed_s':elapsed,'rss_peak_kib':usage.ru_maxrss,'cpu_s':round(usage.ru_utime+usage.ru_stime,3),
            'samples_fields':['elapsed_s',*status_fields], 'series':series}

data={'node':subprocess.check_output(['node','-v'],text=True).strip(),'scope':'serial direct CLI, exact captured stock bytes, diagnostic only','engine':{'official':'404ce4eb53ad13dc142babb16f4e651ae64c20c8','current':'local table-owner-index candidate'},'cases':[]}
for n,stamp,profile in cases:
    source=next((r/'evidence'/f'generated-opt-{n}-{stamp}'/'official').glob('input-*'))
    row={'case':'nasty'+n,'profile':profile,'input_size':source.stat().st_size,'runs':[]}
    data['cases'].append(row)
    for i,k in enumerate(('official','current','current','official')):
        rr=track(engines[k],source,p/f'{n}-{i}-{k}.lua',p/f'{n}-{i}-{k}.stderr')
        rr.pop('series')
        rr.pop('samples_fields')
        rr['side']=k
        row['runs'].append(rr)
        print(n,k,rr['exit'],rr['elapsed_s'],rr['rss_peak_kib'],flush=True)
        (p/'diagnostic.json').write_text(json.dumps(data,indent=2)+'\n')
