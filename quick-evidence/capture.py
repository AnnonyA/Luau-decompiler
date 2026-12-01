import hashlib, json, os, subprocess
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

here = Path.cwd()
temp = Path(os.environ["RUNNER_TEMP"])
fixed = here/"fixed"
for folder in ("bytes", "sources", "specs"):
    (fixed/folder).mkdir(parents=True,exist_ok=True)
official = json.loads((here/"verification/quick-evidence/roster.json").read_text())
assert official["suite"] == {"name":"rosetta-5","tier":"quick","hash":"129598ee2db56d2e"}
assert official["profiles"] == ["O0g1","O1g1","O2g1","O0g2","O1g2","O2g2"]
r = here/"bin/rosetta"
rows = []
for section in official["sections"]:
    for case in section["tests"]:
        name = case["name"]
        section_id = section["id"]
        if section_id == "generated":
            grammar, seed = ("nasty", name[5:]) if name.startswith("nasty") else ("full", name[4:])
            source = subprocess.check_output([r, "gen", seed, "--grammar", grammar])
        else:
            path = {"cases":here/"rosetta/cases", "limits":temp/"quick-limits",
                    "libraries":here/"rosetta/libraries"/name, "mutants":temp/"quick-mutants"}[section_id]
            source = (path/(name+".luau")).read_bytes()
        (fixed/"sources"/(name+".luau")).write_bytes(source)
        if section_id == "libraries":
            (fixed/"specs"/(name+".luau")).write_bytes((here/"rosetta/libraries"/name/"spec.luau").read_bytes())
        for profile in official["profiles"]:
            rows.append({"name":name,"profile":profile,"section":section_id})
def compile_row(row):
    name, profile = row["name"],row["profile"]
    dest = fixed/"bytes"/(name+"-"+profile+".luauc")
    subprocess.run([r,"compile",fixed/"sources"/(name+".luau"),"--profile",profile,"--output",dest],check=True)
    row["sha256"] = hashlib.sha256(dest.read_bytes()).hexdigest()
with ThreadPoolExecutor(max_workers=2) as pool:
    list(pool.map(compile_row,rows))
assert len(rows) == 1062 and len({(r["name"],r["profile"]) for r in rows}) == 1062
(fixed/"manifest.json").write_text(json.dumps(rows,indent=2)+"\n")
print(len(rows), "Quick rows sealed")
