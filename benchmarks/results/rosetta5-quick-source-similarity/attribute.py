"""Attribute each unmatched Rosetta shape token exactly once; diagnostic only."""
import argparse,bisect,json,collections,pathlib,re,statistics
from functools import lru_cache
parser=argparse.ArgumentParser()
parser.add_argument('out',type=pathlib.Path)
parser.add_argument('corpus',type=pathlib.Path)
parser.add_argument('--save',type=pathlib.Path)
args=parser.parse_args()
# A name alone contributes no distance. The labels describe surrounding syntax.
types=r'(?:nil|boolean|number|string|thread|buffer|vector|any|unknown|never|[A-Z][A-Za-z0-9_]*)(?:\?|\[\])?'
annotation=re.compile(rb':\s*'+(types+r'(?:\s*\|\s*'+types+')*').encode()+rb'(?!\w)(?!\s*\()')
boundary=re.compile(rb'\(true and ([A-Za-z_][\w.:(\[]*)\)(?=\()|\(([A-Za-z_]\w*(?:\.\w+)*)\)(?=\()')
decl=re.compile(rb'^\s*(?:local\s+|const\s+)?([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?:[+*/.%^-]?=|$)')
numop=re.compile(rb'[-+*/%^#<>~]=?|\.\.|==|%')
control={b'if',b'then',b'else',b'elseif',b'end',b'while',b'until',b'repeat',b'do',b'for',b'break',b'continue',b'in',b'and',b'or',b'not',b'return'}
@lru_cache(maxsize=32)
def ctx(path):
 text=path.read_bytes()
 lines=text.split(b'\n')
 starts=[0]
 for l in lines:starts.append(starts[-1]+len(l)+1)
 freq=collections.Counter(re.findall(rb'\b[A-Za-z_]\w*\b',text))
 return text,lines,starts,freq
def classes(path,coords,inserted):
 text,lines,starts,freq=ctx(path)
 local={}
 for idx,line in enumerate(lines):
  m=decl.match(line)
  if m and line.lstrip().startswith(b'local ') and b',' not in m[1] and b'=' in line[m.end()-1:] and freq[m[1]]==2: local[m[1]]=idx
 out=[]; last=-1
 for l,r in coords:
  row=bisect.bisect_right(starts,l)-1; word=text[l:r]; col=l-starts[row]
  if row!=last:
   line=lines[row]; left=line.strip(); m=decl.match(line); ctl=bool(re.match(rb'(?:if\b|elseif\b|while\b|for\b|until\b|repeat\b|else\b|break\b|continue\b)',left))
   a=[v.span() for v in annotation.finditer(line)]; fences=[]
   for v in boundary.finditer(line):
    g=1 if v[1] is not None else 2
    fences.extend([(v.start(),v.start(g)),(v.end(g),v.end())])
   arithmetic=bool(re.search(rb" [*%+/-] |\.\.|0x",line))
   last=row; in_table=False; in_index=False
  t=None
  if inserted and (any(lo<=col<hi for lo,hi in fences) or word==b';' and line.rstrip().endswith(b';')): t='call boundaries'
  elif any(lo<=col<hi for lo,hi in a) or left.startswith((b'type ',b'export type ')):t='type syntax'
  elif inserted and (word in local or (m and m[1] in local and row==local[m[1]] and col<m.end())): t='single-use temporaries'
  elif word in control or ctl and not word in (b'(',b')'): t='control and short circuit'
  elif word in (b'(',b')'):t='grouping and call syntax'
  elif word in (b'local',b'const',b'function',b'=') or m and col<m.end():t='declarations and assignments'
  elif word in (b'{',b'}',b'[',b']',b'.',b':') or in_table or in_index:t='table construction and access'
  elif numop.fullmatch(word) or (arithmetic and (word[:1].isdigit() or word in (b'true',b'false',b'nil'))):t='arithmetic and constants'
  elif re.fullmatch(rb'[A-Za-z_]\w*',word) and (word in (b'false',b'true',b'nil') or m and inserted and m[1] in local):t='arithmetic and constants' if not inserted or not m else 'single-use temporaries'
  elif re.fullmatch(rb'[A-Za-z_]\w*',word) and text[r:r+1]==b'(':t='grouping and call syntax'
  else:t='other expression tokens'
  if word in (b"{",b"}"): in_table=word==b"{"
  if word in (b"[",b"]"): in_index=word==b"["
  out.append(t)
 return out
rows=[];scores=collections.Counter();bydir=collections.defaultdict(collections.Counter)
for f in sorted(args.out.glob('*/*/*.diff')):
 d=json.loads(f.read_bytes()); rel=f.relative_to(args.out); src=args.corpus/rel.parent/'source.luau';dst=f.with_suffix('.luau')
 n=len(d['a'])+len(d['b']); units=collections.Counter()
 for side,path,indices in [('a',src,(0,1)),('b',dst,(2,3))]:
  c=classes(path,d[side],side=='b')
  for h in d['ops']: units.update(c[h[indices[0]]:h[indices[1]]])
 for k,v in units.items():scores[k]+=100*v/n;bydir[rel.parts[0]][k]+=100*v/n
 rows.append(dict(section=rel.parts[0],case=rel.parts[1],profile=f.stem,similarity=100-100*sum(units.values())/n,points={k:100*v/n for k,v in units.items()}))
print(len(rows),round(statistics.mean(r['similarity'] for r in rows),4))
print([(k,round(v/len(rows),3)) for k,v in scores.most_common()])
if args.save:args.save.write_text(json.dumps({'roundTrips':len(rows),'families':{k:v/len(rows) for k,v in scores.most_common()},'rows':rows},indent=1)+'\n')
