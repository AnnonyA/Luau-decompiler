#!/usr/bin/env python3
"""Replay selected pinned upstream Roact specs from the exact corpus bytecodes."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
SUMMARY = b"OBS\troact.spec.summary\t5\t31\t163\t0\t360\t6"
LINE_SENSITIVE = (
    b'OBS\troact.spec.assertion\t7\t"src/createElement.spec"\t'
    b'" / should have a `source` member if elementTracing is set"\t"type"',
    b'OBS\troact.spec.assertion\t7\t"src/Component.spec/getElementTraceback.spec"\t'
    b'" / should return stack traces in initial renders"\t"type"',
)
ROACT_LINES = re.compile(rb"(roact/src/(?:createElement\.spec|Config|Component\.spec/getElementTraceback\.spec)\.lua:)\d+")


def compare_source_line_offsets(stdout):
    """Only these two source-type assertions emit recompilation line positions."""
    out = []
    active = False
    seen = set()
    for line in stdout.splitlines(keepends=True):
        match = next((prefix for prefix in LINE_SENSITIVE if line.startswith(prefix)), None)
        if match:
            if active or match in seen:
                raise ValueError("nested or repeated Roact source observation")
            active = True
            seen.add(match)
        if active:
            out.append(ROACT_LINES.sub(rb"\g<1><line>", line))
            active = line.rstrip(b"\r\n").endswith(b"\\")
        else:
            out.append(line)
    if active or seen != set(LINE_SENSITIVE):
        raise ValueError("missing or incomplete Roact source observation")
    return b"".join(out)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def replay(report, directory, compiler, host, save=None):
    locked = json.loads((HERE / "heldouts" / "upstream-roact-specs.json").read_text())
    if next((p["revision"] for p in report["upstream"] if p["id"] == "roact"), None) != locked["revision"]:
        raise ValueError("unexpected Roact revision")
    inventory = locked["files"]
    files = {"roact/" + f for f in inventory}
    if len(files) != 79:
        raise ValueError("invalid locked Roact corpus")
    rows = {}
    for row in report["rows"]:
        if row["project"] != "roact":
            continue
        key = row["profile"], "roact/" + row["file"]
        if key in rows:
            raise ValueError(f"duplicate Roact row: {key}")
        rows[key] = row
    if rows.keys() != {(p, f) for p in PROFILES for f in files}:
        raise ValueError("missing or unexpected profile artifacts")
    specs = [f.removesuffix(".lua") for f in locked["specs"]]
    if len(specs) != 31 or not {"roact/" + f + ".lua" for f in specs}.issubset(files):
        raise ValueError("invalid locked Roact spec list")
    runtime = (HERE / "runtime.luau").read_text()
    tests = (HERE / "heldouts" / "upstream-roact-specs.luau").read_text()
    encode = lambda seq: "{ " + ", ".join(json.dumps(s) for s in seq) + " }"
    boot = ("local run=(function()\n" + runtime + "\nend)()\n"
            + "local suiteNames = " + encode(specs) + "\n"
            + "local suite=(function()\n" + tests + "\nend)()\n"
            + "run(" + encode(sorted(files)) + ',suite,"roact",{})\n')
    out = {}
    with tempfile.TemporaryDirectory(prefix="roact-native-specs-") as tmp:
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
                        raise ValueError(f"{profile}/{side}: unsealed Roact bytecode {f}")
                proc = subprocess.run([host, bytecode, root], capture_output=True, timeout=45)
                if save is not None:
                    (save / f"{profile}-{side}.stdout").write_bytes(proc.stdout)
                    (save / f"{profile}-{side}.stderr").write_bytes(proc.stderr)
                if proc.returncode:
                    raise ValueError(f"{profile}/{side}: {proc.stderr.decode(errors='replace')}")
                traces.append((proc.stdout, proc.stderr))
            comparable = [compare_source_line_offsets(stdout) for stdout, _ in traces]
            if comparable[0] != comparable[1] or traces[0][1] != traces[1][1]:
                raise ValueError(f"{profile}: original and rebuilt traces differ beyond source line offsets")
            lines = traces[0][0].splitlines()
            coverage = {line[8:].decode() for line in lines if line.startswith(b"COVERED\t")}
            assertions = sum(line.startswith(b"OBS\troact.spec.assertion\t") for line in lines)
            cases = sum(line.startswith(b"OBS\troact.spec.case\t") for line in lines)
            if (lines.count(SUMMARY) != 1 or lines[-1:] != [b"DONE"] or assertions != 360 or cases != 163 or
                    sum(line.startswith(b"OBS\troact.spec.skipped\t") for line in lines) != 6
                    or not {"roact/" + f + ".lua" for f in specs}.issubset(coverage) or not coverage.issubset(files)):
                raise ValueError(f"{profile}: incomplete Roact case/assertion trace or module coverage")
            out[profile] = {"suites": 31, "cases": cases, "skipped": 6, "assertions": assertions,
                            "loaded": len(coverage), "source_line_offsets_compared": True,
                            "original_stdout_sha256": digest(traces[0][0]),
                            "rebuilt_stdout_sha256": digest(traces[1][0]),
                            "comparable_stdout_sha256": digest(comparable[0]),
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
    print(json.dumps({"scope": "optional native Roact specs; no changes to frozen scoring",
                      "engine": report["engine_base_commit"], "profiles": profiles}, indent=2))


if __name__ == "__main__":
    main()
