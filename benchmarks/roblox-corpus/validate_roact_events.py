#!/usr/bin/env python3
"""Replay two additional pinned Roact spec modules with isolated event handlers."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from validate_roact_specs import HERE, PROFILES, digest

SUITES = ("src/SingleEventManager.spec", "src/getDefaultInstanceProperty.spec")
SUMMARY = b"OBS\troact.spec.summary\t5\t2\t16\t0\t27\t0"


def replay(report_path, compiler, host, save):
    report = json.loads(report_path.read_bytes())
    lock = json.loads((HERE / "heldouts/upstream-roact-specs.json").read_bytes())
    revision = next((x["revision"] for x in report["upstream"] if x["id"] == "roact"), None)
    if revision != lock["revision"] or report["engine_dirty"] is not False:
        raise ValueError("unexpected Roact revision or dirty scored engine")
    if digest(compiler.read_bytes()) != report["compiler_sha256"]:
        raise ValueError("expected the scored report's exact compiler")
    names = sorted("roact/" + module for module in lock["files"])
    selected = {"roact/" + name + ".lua" for name in SUITES}
    rows = {}
    for row in report["rows"]:
        if row["project"] == "roact":
            key = row["profile"], "roact/" + row["file"]
            if key in rows:
                raise ValueError(f"duplicate corpus artifact: {key}")
            rows[key] = row
    if len(names) != 79 or not selected <= set(names) or set(rows) != {(p, m) for p in PROFILES for m in names}:
        raise ValueError("unexpected Roact corpus inventory")
    render = lambda items: "{" + ", ".join(json.dumps(v) for v in items) + "}"
    runtime = (HERE / "runtime.luau").read_text()
    adapter = (HERE / "heldouts/upstream-roact-specs.luau").read_text()
    fixture = (HERE / "heldouts/upstream-roact-events.luau").read_text()
    program = ("local run=(function()\n"+runtime+"\nend)()\nlocal suiteNames="+render(SUITES)
               +"\nlocal suite=(function()\n"+adapter+"\nend)()\n"
               +"local function tests(root, requireModule, emit, runtime)\n"+fixture
               +"\nreturn suite(root, requireModule, emit)\nend\nrun("
               +render(names)+',tests,"roact",{})\n')
    result = {}
    with tempfile.TemporaryDirectory(prefix="luvex-roact-events-") as temp:
        boot = Path(temp) / "run.luau"
        boot.write_text(program)
        bytecode = boot.with_suffix(".luac")
        bytecode.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", boot], timeout=25))
        for profile in PROFILES:
            traces = []
            for side, key in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                directory = report_path.parent / profile / side
                for name in names:
                    f = directory / (name + ".luac")
                    if digest(f.read_bytes()) != rows[profile, name][key]:
                        raise ValueError(f"unsealed bytecode: {f}")
                proc = subprocess.run([host, bytecode, directory], capture_output=True, timeout=35)
                if save:
                    (save / f"{profile}-{side}.stdout").write_bytes(proc.stdout)
                    (save / f"{profile}-{side}.stderr").write_bytes(proc.stderr)
                if proc.returncode or proc.stderr:
                    raise ValueError(f"{profile}/{side}: {proc.stderr.decode(errors='replace')}")
                traces.append(proc.stdout)
            if traces[0] != traces[1]:
                raise ValueError(f"{profile}: original and rebuilt Roact event outputs differ")
            lines = traces[0].splitlines()
            modules = {line[8:].decode() for line in lines if line.startswith(b"COVERED\t")}
            if (not selected <= modules or not modules <= set(names) or lines.count(SUMMARY) != 1
                or lines[-1:] != [b"DONE"] or sum(l.startswith(b"OBS\troact.spec.case\t") for l in lines) != 16
                or sum(l.startswith(b"OBS\troact.spec.assertion\t") for l in lines) != 27):
                raise ValueError(f"{profile}: incomplete event/default-property traces")
            result[profile] = {"cases": 16, "assertions": 27, "loaded": sorted(modules),
                               "stdout_sha256": digest(traces[0])}
    return {"engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_path.read_bytes()),
            "host_sha256": digest(host.read_bytes()), "upstream_revision": revision, "profiles": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("results", "compiler", "host"):
        parser.add_argument("--" + flag, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    args = parser.parse_args()
    try:
        save = args.save_traces.resolve() if args.save_traces else None
        if save:
            save.mkdir(parents=True, exist_ok=True)
        print(json.dumps(replay(args.results.resolve(), args.compiler.resolve(), args.host.resolve(), save), indent=2))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
