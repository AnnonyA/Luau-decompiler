#!/usr/bin/env python3
from pathlib import Path
import hashlib,os,sys
folder,raw=sys.argv[1:]
p=Path(folder)/hashlib.sha256(Path(raw).read_bytes()).hexdigest()
if p.is_file():
    sys.stdout.buffer.write(p.read_bytes())
else:
    os.execl('./adapters/annonya.sh','./adapters/annonya.sh',raw)
