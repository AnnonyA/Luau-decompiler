from pathlib import Path
import sys,hashlib
root,out=map(Path,sys.argv[1:3])
known={}
blocked=set()
def record(b,source):
    k=hashlib.sha256(b.read_bytes()).hexdigest()
    if k in known and known[k].read_bytes()!=source.read_bytes():
        blocked.add(k)
    known[k]=source.resolve()
for p in root.rglob('output.luau'):
    files=sorted(p.parent.glob('*.luauc'))
    if not files or any(f.read_bytes()!=files[0].read_bytes() for f in files[1:]):continue
    record(files[0],p)
if len(sys.argv)>3:
    for p in Path(sys.argv[3]).glob('*/input.luauc'):
        record(p,p.with_name('candidate.luau'))
out.mkdir(parents=True,exist_ok=True)
for k,v in known.items():
    if k not in blocked:(out/k).symlink_to(v)
print(f'{len(known)-len(blocked)} engine-produced replay entries; {len(blocked)} conflicts omitted')
