#!/usr/bin/env python3
"""Run pinned RbxUtil upstream specs in four sealed bytecode lanes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
SPEC = "rbxutil/modules/component/init.test.luau"
SYMBOL = "rbxutil/modules/symbol/init.luau"
SUPPORT = "rbxutil/ci/Test.luau"
FILES = ("promise/lib/init.lua", "rbxutil/modules/component/init.luau", SPEC,
         "rbxutil/modules/signal/init.luau", SYMBOL, "rbxutil/modules/trove/init.luau")
ALIASES = [("rbxutil/modules", name, target) for name, target in (
    ("Signal", "rbxutil/modules/signal"), ("Symbol", "rbxutil/modules/symbol"),
    ("Trove", "rbxutil/modules/trove"), ("Promise", "promise/lib"))]


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def checked(path, checksum):
    blob = path.read_bytes()
    if digest(blob) != checksum:
        raise ValueError(f"unsealed input: {path}")
    return blob


def compile_to(compiler, src, dst):
    dst.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", src], timeout=20))


def lua(values):
    if isinstance(values, str):
        return json.dumps(values)
    return "{" + ",".join(lua(x) for x in values) + "}"


def replay(report_path, upstream, compiler, host, logs, suite="component"):
    if suite == "component":
        spec, files, aliases, label, count = SPEC, FILES, ALIASES, b"component.specs", 9
    elif suite == "table-util":
        spec = "rbxutil/modules/table-util/init.test.luau"
        files = ("rbxutil/modules/table-util/init.luau", spec)
        aliases, label, count = [], b"tableutil.specs", 40
    else:
        raise ValueError(f"unsupported upstream suite: {suite}")
    report_bytes = report_path.read_bytes()
    report = json.loads(report_bytes)
    lock = json.loads((HERE / "heldouts/upstream-rbxutil-tests.json").read_bytes())
    revision = next((p["revision"] for p in report["upstream"] if p["id"] == "rbxutil"), None)
    if report["engine_dirty"] is not False or revision != lock["revision"]:
        raise ValueError("unexpected revision or dirty scored engine")
    checked(compiler, report["compiler_sha256"])
    runtime = (HERE / "runtime.luau").read_text()
    scenario = (HERE / f"heldouts/upstream-{suite}-spec.luau").read_text()
    harness = ("local run=(function()\n" + runtime + "\nend)()\nlocal spec=(function()\n" + scenario +
               '\nend)()\nrun(' + lua((*files, SUPPORT)) + ',spec,"rbxutil",' + lua(aliases) + ")\n")
    assets, required = {}, set(files)
    for row in [*report["rows"], *report["runtime_dependencies"]]:
        path = row["project"] + "/" + row["file"]
        if path in required:
            key = row["profile"], path
            if key in assets:
                raise ValueError(f"duplicate sealed case: {key}")
            assets[key] = row
    if set(assets) != {(profile, path) for profile in PROFILES for path in files}:
        raise ValueError("incomplete sealed upstream suite inventory")
    output = {}
    with tempfile.TemporaryDirectory(prefix="luvex-component-upstream-") as tmp:
        root = Path(tmp)
        source, boot = root / "boot.luau", root / "boot.luac"
        source.write_text(harness)
        compile_to(compiler, source, boot)
        helper, support_fn = root / "Test.luau", root / "Test.luac"
        helper.write_bytes(checked(upstream / "ci/Test.luau", lock["source_sha256"]["ci/Test.luau"]))
        compile_to(compiler, helper, support_fn)
        for profile in PROFILES:
            traces = {}
            for prod in ("original", "rebuilt"):
                for test_side in ("original", "rebuilt"):
                    lane = f"{prod}-production.{test_side}-spec"
                    dest = root / profile / lane
                    for module in (*files, SUPPORT):
                        relative = module + ".luac"
                        target = dest / relative
                        target.parent.mkdir(parents=True, exist_ok=True)
                        if module == SUPPORT:
                            target.write_bytes(support_fn.read_bytes())
                            continue
                        side = test_side if module == spec else prod
                        asset = assets[profile, module]
                        field = "bytecode_sha256" if side == "original" or (
                            module == SYMBOL and "rebuilt_sha256" not in asset) else "rebuilt_sha256"
                        target.write_bytes(checked(report_path.parent / profile / side / relative, asset[field]))
                    result = subprocess.run([host, boot, dest], capture_output=True, timeout=25)
                    if logs:
                        (logs / f"{profile}.{lane}.stdout").write_bytes(result.stdout)
                        (logs / f"{profile}.{lane}.stderr").write_bytes(result.stderr)
                    lines = result.stdout.splitlines()
                    coverage = {line[8:].decode() for line in lines if line.startswith(b"COVERED\t")}
                    if (result.returncode or result.stderr or coverage != set((*files, SUPPORT)) or
                        lines[-1:] != [b"DONE"] or not result.stdout.startswith(b"OBS\t"+label+b"\t2\ttrue\t") or
                        any(result.stdout.count(expected) != 1 for expected in (f"{count} Total".encode(), f"{count} Passed".encode(), b"0 Failed"))):
                        raise ValueError(f"{profile}/{lane}: wrong upstream suite results: {result.stdout!r} {result.stderr!r}")
                    traces[lane] = result.stdout
            if len(set(traces.values())) != 1:
                raise ValueError(f"{profile}: original and rebuilt upstream suites differ")
            output[profile] = {lane: digest(trace) for lane, trace in traces.items()}
    return {"engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_bytes),
            "host_sha256": digest(host.read_bytes()), "scenario_sha256": digest(scenario.encode()),
            "upstream_revision": revision, "scope": f"independent {suite} upstream spec replay in a native headless host",
            "passing_specs_per_profile": count, "profiles": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("results", "upstream", "compiler", "host"):
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument("--suite", choices=("component","table-util"), default="component")
    parser.add_argument("--save-traces", type=Path, help="New directory for raw stdout and stderr")
    args = parser.parse_args()
    if args.save_traces:
        args.save_traces.mkdir()
    print(json.dumps(replay(args.results.resolve(), args.upstream.resolve(), args.compiler.resolve(),
                            args.host.resolve(), args.save_traces, args.suite), indent=2))


if __name__ == "__main__":
    main()
