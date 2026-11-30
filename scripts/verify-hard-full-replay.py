"""Replay archived Hard Full bytecode through LUVEX and the unchanged Rosetta CLI."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(__doc__)
for name in ("before", "after", "sealed", "rosetta", "suite", "out"):
    parser.add_argument("--" + name, type=Path, required=True)
parser.add_argument("--jobs", type=int, default=2)
args = parser.parse_args()
before, after, sealed, rosetta, suite, out = (
    getattr(args, name).resolve() for name in ("before", "after", "sealed", "rosetta", "suite", "out")
)
out.mkdir(parents=True, exist_ok=True)
sources = out / "sources"
sources.mkdir(exist_ok=True)
records = json.loads((sealed/"rows.json").read_bytes())
by_key = {}
for row in records:
    by_key.setdefault((row["test"], row["profile"], row["sha256"]), []).append(row)
tests = {test for test, _, _ in by_key}
missing_mutants = any(name.startswith("mut") and not (sealed/"sources"/(name+".luau")).exists() for name in tests)
if missing_mutants:
    subprocess.run([rosetta, "mutate", "--pool", suite/"cases", "--count", "1000", "--seed", "1", "--dump", sources], check=True)
for name in sorted(tests):
    dest = sources/(name+".luau")
    archive = sealed/"sources"/(name+".luau")
    if archive.exists():
        dest.write_bytes(archive.read_bytes())
    elif name.startswith(("seed", "nasty")):
        grammar, seed = ("nasty", name[5:]) if name.startswith("nasty") else ("full", name[4:])
        dest.write_bytes(subprocess.check_output([rosetta, "gen", seed, "--grammar", grammar]))
    if not dest.is_file():
        raise ValueError("Missing case " + name)

adapter = out/"decompile-sealed"
adapter.write_text('#!/bin/sh\nexec node "$1/dist/cli.js" decompile "$SEALED_INPUT"\n')
adapter.chmod(0o755)

def replay(key):
    test, profile, digest = key
    bytecode = sealed/"bytes"/(digest+".luauc")
    assert hashlib.sha256(bytecode.read_bytes()).hexdigest() == digest
    directory = out/(test+"-"+profile+"-"+digest)
    directory.mkdir(exist_ok=True)
    env = dict(os.environ, SEALED_INPUT=str(bytecode))
    cmd = [rosetta, "check", "--decompiler", f"before={adapter} {before} {{}}", "--decompiler", f"after={adapter} {after} {{}}",
           "--profiles", profile, "--report", directory/"comparison.json", sources/(test+".luau")]
    result = subprocess.run(cmd, cwd=directory, env=env, capture_output=True)
    if result.returncode not in (0, 1):
        raise RuntimeError(result.stderr.decode())
    detail = json.loads((directory/"comparison.json").read_bytes())
    verdict = {}
    for engine in ("before","after"):
        counts = detail["totals"][engine]
        if sum(counts.values()) != 1:
            raise RuntimeError(f"Invalid case count: {test} {profile} {counts}")
        verdict[engine] = next(k for k,v in counts.items() if v == 1)
    if test == "mut1-957":
        original = subprocess.check_output([rosetta, "run", bytecode])
        (directory/"original.trace").write_bytes(original)
        for label, root in (("before",before),("after",after)):
            source = directory/(label+".luau")
            source.write_bytes(subprocess.check_output(["node",root/"dist/cli.js","decompile",bytecode]))
            product = directory/(label+".luauc")
            subprocess.run([rosetta,"compile",source,"--profile",profile.split("+")[0],"--output",product],check=True)
            trace = subprocess.check_output([rosetta,"run",product])
            (directory/(label+".trace")).write_bytes(trace)
            if (trace == original) != (verdict[label] == "pass"):
                raise ValueError("Exact observation and stock comparator disagree at " + digest)
    row = dict(test=test,profile=profile,sha256=digest,**verdict,
               cohorts=[r["cohort"] for r in by_key[key]], detail=detail.get("failures",{}))
    if test == "mut1-957" or verdict["before"] != verdict["after"]:
        print(json.dumps(row), flush=True)
    return row

keys = sorted(by_key, key=lambda x:(x[0] != "mut1-957",x))
with ThreadPoolExecutor(max_workers=args.jobs) as pool:
    rows = list(pool.map(replay,keys))
(out/"ledger.jsonl").write_text("".join(json.dumps(row)+"\n" for row in rows))
for cohort in sorted({r["cohort"] for r in records}):
    tally = [r for r in rows if cohort in r["cohorts"]]
    print(cohort,len(tally),*(sum(r[k]=="pass" for r in tally) for k in ("before","after")),flush=True)
if any(r["before"] == "pass" and r["after"] != "pass" for r in rows):
    raise SystemExit("Lost a previously passing exact input")
if any(r["after"] != "pass" for r in rows if r["test"] == "mut1-957"):
    raise SystemExit("The priority case still fails")
