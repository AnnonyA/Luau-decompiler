#!/usr/bin/env python3
"""Reproducible Roblox library round trips; never counts a syntax pass as semantics."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
LOCK = json.loads((HERE / "corpus.json").read_text())


def process(argv, *, timeout=40, cwd=None):
    try:
        result = subprocess.run(argv, capture_output=True, timeout=timeout, cwd=cwd)
        return result.returncode, result.stdout, result.stderr
    except subprocess.TimeoutExpired as e:
        return 124, e.stdout or b"", (e.stderr or b"") + b"\ntimeout"


def checked(argv, **options):
    rc, stdout, stderr = process(argv, **options)
    if rc:
        raise RuntimeError(f"{argv[0]} exited {rc}: {stderr.decode(errors='replace')[-1600:]}")
    return stdout


def sha(data):
    return hashlib.sha256(data).hexdigest()


def inventory(upstream):
    files = []
    support = []
    for project in LOCK["projects"]:
        repo = upstream / project["id"]
        if not repo.exists():
            repo.mkdir(parents=True)
            checked(["git", "init", "-q"], cwd=repo)
            checked(["git", "fetch", "-q", "--depth", "1",
                     f"https://github.com/{project['repo']}.git", project["revision"]], cwd=repo, timeout=120)
            checked(["git", "checkout", "-q", "--detach", "FETCH_HEAD"], cwd=repo)
        actual = checked(["git", "rev-parse", "HEAD"], cwd=repo).decode().strip()
        if actual != project["revision"] or checked(["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo):
            raise RuntimeError(f"Upstream is not clean and pinned: {project['id']} {actual}")
        paths = sorted(checked(["git", "ls-files", "-z", "--", *project["roots"]], cwd=repo).decode().split("\0"))
        chosen = [repo / name for name in paths if Path(name).suffix in (".lua", ".luau")]
        if not chosen or any(p.is_symlink() or not p.is_file() or ".." in p.relative_to(repo).parts for p in chosen):
            raise RuntimeError(f"Invalid fixture inventory for {project['id']}")
        files += [(project["id"], p, p.relative_to(repo).as_posix()) for p in chosen]
        for rel in project.get("runtime_deps", []):
            dep = repo / rel
            if Path(rel).is_absolute() or ".." in Path(rel).parts or dep.is_symlink() or dep in chosen or not dep.is_file():
                raise RuntimeError(f"Invalid runtime-only dependency: {rel}")
            if checked(["git", "ls-files", "--", rel], cwd=repo).decode().strip() != rel:
                raise RuntimeError(f"Runtime-only dependency not pinned: {rel}")
            support.append((project["id"], dep, rel))
    return files, support


def tokens(host, path):
    rows = [s.split("\t") for s in checked([host, "--tokens", path]).decode().splitlines()]
    def token(row):
        kind, key, text = row
        return (kind, text), key if key != "-" else (kind, text)
    pairs = [token(row) for row in rows]
    return [k for k, _ in pairs], [k for _, k in pairs]


def similarity(a, b):
    """Exact longest common token subsequence, implemented with bit rows."""
    if a == b:
        return 100.0
    if len(a) < len(b):
        a, b = b, a
    masks = {}
    for i, token in enumerate(b):
        masks[token] = masks.get(token, 0) | (1 << i)
    row = 0
    for token in a:
        offered = row | masks.get(token, 0)
        row = offered & ~(offered - ((row << 1) | 1))
    return 200 * row.bit_count() / (len(a) + len(b))


def quote(value):
    # Corpus paths are compile-time input, not Luau patterns.
    return json.dumps(value, ensure_ascii=False)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--upstream", required=True, type=Path)
    cli.add_argument("--compiler", required=True, type=Path)
    cli.add_argument("--host", required=True, type=Path)
    cli.add_argument("--output", required=True, type=Path)
    cli.add_argument("--engine", type=Path, default=REPO, help="built engine checkout to measure")
    cli.add_argument("--jobs", type=int, default=4)
    cli.add_argument("--profiles", nargs="+")
    cli.add_argument("--tier", choices=["audit", "roundtrip", "scenarios"], default="audit")
    args = cli.parse_args()
    up, compiler, host, out = [p.resolve() for p in (args.upstream, args.compiler, args.host, args.output)]
    engine = args.engine.resolve()
    out.mkdir(parents=True, exist_ok=True)
    profiles = [(o,g) for o,g in LOCK["profiles"] if args.profiles is None or f"O{o}g{g}" in args.profiles]
    if not profiles or (args.profiles is not None and set(args.profiles) != {f"O{o}g{g}" for o,g in profiles}):
        cli.error("unknown or empty compiler profile selection")
    files, support = inventory(up)
    licenses = {}
    for project in LOCK["projects"]:
        project_id = project["id"]
        repo = up / project_id
        tracked = checked(["git", "ls-files", "-z", "--", "LICENSE*", "NOTICE*", "COPYING*"], cwd=repo).decode().split("\0")
        for name in sorted(p for p in tracked if p and "/" not in p):
            origin = repo / name
            if origin.is_symlink() or not origin.is_file():
                raise RuntimeError(f"Invalid license or notice for {project_id}: {name}")
            license_path = out / "licenses" / project_id / name
            license_path.parent.mkdir(parents=True, exist_ok=True)
            contents = origin.read_bytes()
            license_path.write_bytes(contents)
            licenses[license_path.relative_to(out).as_posix()] = sha(contents)
    token_cache = {p: tokens(host, p) for _, p, _ in files}
    compiler_sha = sha(compiler.read_bytes())
    engine_rev = checked(["git","rev-parse","HEAD"],cwd=engine).decode().strip()
    engine_dirty = bool(checked(["git","status","--porcelain","--untracked-files=no"],cwd=engine))
    harness_rev = checked(["git", "rev-parse", "HEAD"], cwd=REPO).decode().strip()
    harness_files = [HERE / "corpus.json", HERE / "host.cpp", HERE / "run.py", HERE / "runtime.luau",
                     *(HERE / "scenarios").glob("*.luau")]
    harness_sha = sha(json.dumps([(p.relative_to(HERE).as_posix(), sha(p.read_bytes()))
                                  for p in sorted(harness_files)], separators=(",", ":")).encode())
    runtime = (HERE / "runtime.luau").read_text()
    scenario_dir = HERE / "scenarios"
    def one(payload):
        (group, path, rel), (o,g) = payload
        name = f"O{o}g{g}"
        fixture = f"{group}/{rel}"
        row = {"project": group, "file": rel, "profile": name, "source_sha256": sha(path.read_bytes()),
               "status": "original_compile_failed", "covered_by": []}
        original = out / name / "original" / (fixture + ".luac")
        rebuilt = out / name / "rebuilt" / (fixture + ".luac")
        source = out / name / "source" / (fixture + ".luau")
        for p in (original, rebuilt, source):
            p.parent.mkdir(parents=True, exist_ok=True)
            p.unlink(missing_ok=True)
        def compile_file(p):
            return process([compiler, "--binary", f"-O{o}", f"-g{g}", p])
        rc, bytecode, err = compile_file(path)
        if rc or not bytecode:
            row["detail"] = err.decode(errors="replace")[-4000:]; return row
        original.write_bytes(bytecode)
        row["bytecode_sha256"] = sha(bytecode)
        rc, text, err = process(["node", engine / "dist/cli.js", "decompile", original])
        source.write_bytes(text)
        if rc or not text:
            row["status"] = "decompile_failed"
            row["detail"] = err.decode(errors="replace")[-4000:]; return row
        rc, bytecode, err = compile_file(source)
        if rc or not bytecode:
            row["status"] = "recompile_failed"
            row["detail"] = err.decode(errors="replace")[-4000:]; return row
        rebuilt.write_bytes(bytecode)
        row["status"] = "roundtrip"
        row["rebuilt_sha256"] = sha(bytecode)
        exact, shape = tokens(host, source)
        expected, expected_shape = token_cache[path]
        row["source_similarity"] = similarity(expected, exact)
        row["shape_similarity"] = similarity(expected_shape, shape)
        row["source_tokens"], row["rebuilt_tokens"] = len(expected), len(exact)
        return row
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
        rows = list(pool.map(one, ((entry, profile) for entry in files for profile in profiles)))
    scenarios = []
    runtime_dependencies = []
    for o,g in profiles:
        name = f"O{o}g{g}"
        subset = [r for r in rows if r["profile"] == name]
        names = [f"{r['project']}/{r['file']}" for r in subset if r.get("bytecode_sha256")]
        for group, path, rel in support:
            fixture = f"{group}/{rel}"
            bytecode = checked([compiler, "--binary", f"-O{o}", f"-g{g}", path])
            if not bytecode:
                raise RuntimeError(f"Empty runtime-only bytecode: {fixture}")
            for side in ("original", "rebuilt"):
                target = out / name / side / (fixture + ".luac")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(bytecode)
            names.append(fixture)
            runtime_dependencies.append({"project":group,"file":rel,"profile":name,
                                         "source_sha256":sha(path.read_bytes()),"bytecode_sha256":sha(bytecode)})
        for project, scenario_name in ((p, s) for p in LOCK["projects"] for s in
                                       (p.get("scenarios") or ([p["scenario"]] if p.get("scenario") else []))):
            picked = scenario_dir / f"{scenario_name}.luau"
            if not picked.is_file():
                scenarios.append({"scenario":scenario_name,"profile":name,"status":"not_tested","detail":"no scenario file"})
                continue
            code = (f"local run = (function()\n{runtime}\nend)()\n"
                    + "local scenario = (function()\n" + picked.read_text() + "\nend)()\n"
                    + "run({" + ",".join(map(quote,names)) + "}, scenario, " + quote(project["id"])
                    + ", {" + ",".join("{"+",".join(map(quote,a))+"}" for a in LOCK["aliases"]) + "})\n")
            harness = out / name / (scenario_name + ".harness.luau")
            harness.write_text(code)
            boot = harness.with_suffix(".luac")
            boot.write_bytes(checked([compiler, "--binary", "-O0", "-g1", harness]))
            def run(side):
                rc, stdout, stderr = process([host, boot, out / name / side], timeout=40)
                (out / name / f"{scenario_name}.{side}.trace").write_bytes(stdout)
                (out / name / f"{scenario_name}.{side}.stderr").write_bytes(stderr)
                return rc, stdout, stderr
            a,b=run("original"),run("rebuilt")
            cov = sorted(set(l.split(b"\t",1)[1].decode() for l in a[1].splitlines() if l.startswith(b"COVERED\t")))
            observations = sum(l.startswith(b"OBS\t") for l in a[1].splitlines())
            status = ("original_runtime_failed" if a[0] else "no_assertions" if not observations else
                      "rebuilt_runtime_failed" if b[0] else "match" if a[1:] == b[1:] else "trace_mismatch")
            if status == "match":
                for row in subset:
                    if f"{row['project']}/{row['file']}" in cov:
                        row["covered_by"].append(scenario_name)
            scenarios.append({"scenario":scenario_name,"profile":name,"status":status,"observations":observations,
                              "loaded":cov,"trace_original_sha256":sha(a[1]),"trace_rebuilt_sha256":sha(b[1]),
                              "detail":(a[2] or b[2]).decode(errors="replace")[-4000:]})
    def summarize(items):
        compiled = [r for r in items if r["status"] == "roundtrip"]
        return {"profiles":len(items),"roundtrips":len(compiled),"observed_matches":sum(bool(r["covered_by"]) for r in items),
                "source_mean":sum(r["source_similarity"] for r in compiled)/len(compiled) if compiled else None,
                "shape_mean":sum(r["shape_similarity"] for r in compiled)/len(compiled) if compiled else None,
                "exact_token_matches":sum(r["source_similarity"] == 100 for r in compiled)}
    report = {"schema":1,"engine_base_commit":engine_rev,"engine_dirty":engine_dirty,
              "engine_cli_sha256":sha((engine/"dist/cli.js").read_bytes()),"compiler_commit":LOCK["compiler"],
              "harness_commit":harness_rev,"harness_sha256":harness_sha,
              "compiler_sha256":compiler_sha,"upstream":LOCK["projects"],"license_files":licenses,
              "similarity_definition":"Luau compiler lexer; comments and whitespace excluded. 2 × exact longest common token subsequence divided by total token count; shape normalizes identifiers and simple literals. Scores cover syntactic round trips only.",
              "summary":summarize(rows),"by_project":{p["id"]:summarize([r for r in rows if r["project"]==p["id"]]) for p in LOCK["projects"]},
              "rows":rows,"scenarios":scenarios,"runtime_dependencies":runtime_dependencies}
    (out/"results.json").write_text(json.dumps(report, indent=2)+"\n")
    for name, row in report["by_project"].items():
        print(name, json.dumps(row))
    for row in scenarios:
        print(row["scenario"], row["profile"], row["status"], row["observations"] if "observations" in row else 0)
    if args.tier in ("roundtrip", "scenarios") and report["summary"]["roundtrips"] != len(rows):
        return 1
    if args.tier == "scenarios" and (not scenarios or any(r["status"] != "match" for r in scenarios)):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
