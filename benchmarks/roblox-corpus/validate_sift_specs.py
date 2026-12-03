#!/usr/bin/env python3
"""Replay every pinned upstream Sift spec from the exact corpus bytecodes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
SUMMARY = b"OBS\tsift.spec.summary\t4\t91\t213\t0\t737"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def replay(report, directory, compiler, host, save=None):
    locked = json.loads((HERE / "heldouts" / "upstream-sift-specs.json").read_text())
    if next((p["revision"] for p in report["upstream"] if p["id"] == "sift"), None) != locked["revision"]:
        raise ValueError("unexpected Sift revision")
    inventory = locked["files"]
    files = {"sift/" + f for f in inventory}
    if len(files) != 193:
        raise ValueError("invalid locked Sift corpus")
    rows = {}
    for row in report["rows"]:
        if row["project"] != "sift":
            continue
        key = row["profile"], "sift/" + row["file"]
        if key in rows:
            raise ValueError(f"duplicate Sift row: {key}")
        rows[key] = row
    if rows.keys() != {(p, f) for p in PROFILES for f in files}:
        raise ValueError("missing or unexpected profile artifacts")
    specs = [f.removesuffix(".lua") for f in inventory if f.endswith(".spec.lua")]
    if len(specs) != 91:
        raise ValueError("invalid locked Sift spec list")
    runtime = (HERE / "runtime.luau").read_text()
    tests = (HERE / "heldouts" / "upstream-sift-specs.luau").read_text()
    encode = lambda seq: "{ " + ", ".join(json.dumps(s) for s in seq) + " }"
    boot = ("local run=(function()\n" + runtime + "\nend)()\n"
            + "local suiteNames = " + encode(specs) + "\n"
            + "local suite=(function()\n" + tests + "\nend)()\n"
            + "run(" + encode(sorted(files)) + ',suite,"sift",{})\n')
    out = {}
    with tempfile.TemporaryDirectory(prefix="sift-native-specs-") as tmp:
        source, bytecode = Path(tmp) / "boot.luau", Path(tmp) / "boot.luac"
        source.write_text(boot)
        bytecode.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=25))
        for profile in PROFILES:
            traces = []
            for side, field in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                root = directory / profile / side
                for f in sorted(files):
                    expected = rows[profile, f].get(field)
                    if not expected or digest((root / (f + ".luac")).read_bytes()) != expected:
                        raise ValueError(f"{profile}/{side}: unsealed Sift bytecode {f}")
                proc = subprocess.run([host, bytecode, root], capture_output=True, timeout=45)
                if save is not None:
                    (save / f"{profile}-{side}.stdout").write_bytes(proc.stdout)
                    (save / f"{profile}-{side}.stderr").write_bytes(proc.stderr)
                if proc.returncode:
                    raise ValueError(f"{profile}/{side}: {proc.stderr.decode(errors='replace')}")
                traces.append((proc.stdout, proc.stderr))
            if traces[0] != traces[1]:
                raise ValueError(f"{profile}: original and rebuilt traces differ")
            lines = traces[0][0].splitlines()
            coverage = {line[8:].decode() for line in lines if line.startswith(b"COVERED\t")}
            assertions = sum(line.startswith(b"OBS\tsift.spec.assertion\t") for line in lines)
            cases = sum(line.startswith(b"OBS\tsift.spec.case\t") for line in lines)
            if (lines.count(SUMMARY) != 1 or lines[-1:] != [b"DONE"] or assertions != 737 or cases != 213
                    or not {"sift/" + f + ".lua" for f in specs}.issubset(coverage) or not coverage.issubset(files)):
                raise ValueError(f"{profile}: incomplete Sift case/assertion trace or module coverage")
            out[profile] = {"suites": 91, "cases": cases, "assertions": assertions,
                            "loaded": len(coverage), "stdout_sha256": digest(traces[0][0]),
                            "stderr_sha256": digest(traces[0][1])}
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--compiler", type=Path, required=True)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    args = parser.parse_args()
    results, compiler, host = (p.resolve() for p in (args.results, args.compiler, args.host))
    try:
        report = json.loads(results.read_text())
        if report.get("engine_dirty") is not False or digest(compiler.read_bytes()) != report.get("compiler_sha256"):
            raise ValueError("expected a clean corpus report and its exact compiler")
        if args.save_traces is not None:
            args.save_traces.mkdir(parents=True, exist_ok=True)
        profiles = replay(report, results.parent, compiler, host, args.save_traces)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps({"scope": "optional native Sift specs; no changes to frozen scoring",
                      "engine": report["engine_base_commit"], "profiles": profiles}, indent=2))


if __name__ == "__main__":
    main()
