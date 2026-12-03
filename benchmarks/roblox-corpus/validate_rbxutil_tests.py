#!/usr/bin/env python3
"""Differentially replay four pinned upstream RbxUtil test modules."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from validate_fusion_specs import HERE, LANES, PROFILES, checked, compile_to, digest

SUMMARY = (b"81 Total\\", b"81 Passed\\", b"0 Failed\\")
ERRORS = (b'OBS\trbxutil.task.errors\t1\t{1="cannot call trove:Add() while cleaning",'
          b'2="cannot call trove:Remove() while cleaning"}')


def replay(report_path, upstream, compiler, host, engine, save):
    report = json.loads(report_path.read_bytes())
    lock = json.loads((HERE / "heldouts/upstream-rbxutil-tests.json").read_bytes())
    revision = next((p["revision"] for p in report["upstream"] if p["id"] == "rbxutil"), None)
    if revision != lock["revision"] or report.get("engine_dirty") is not False:
        raise ValueError("unexpected corpus revision or dirty scored engine")
    checked(compiler, report["compiler_sha256"])
    checked(engine / "dist/cli.js", report["engine_cli_sha256"])
    specs = {f"modules/{p}/init.test.luau" for p in lock["packages"]}
    fixed = {"ci/Test.luau"}
    expected = {"rbxutil/" + n for n in specs | fixed | {f"modules/{p}/init.luau" for p in lock["packages"]}}
    assert specs | fixed == lock["source_sha256"].keys()
    assets = {}
    for row in [*report["rows"], *report["runtime_dependencies"]]:
        if row["project"] == "rbxutil":
            key = row["profile"], row["file"]
            if key in assets:
                raise ValueError("duplicate corpus artifact")
            assets[key] = row
    names = {name for _, name in assets}
    if set(assets) != {(profile, name) for profile in PROFILES for name in names}:
        raise ValueError("unexpected corpus inventory")
    optional = set(lock["source_sha256"]) - names
    if optional != {"ci/Test.luau", "modules/symbol/init.test.luau"}:
        raise ValueError("unexpected non-corpus RbxUtil modules")
    modules = sorted("rbxutil/" + n for n in names | optional)
    listing = "{" + ", ".join(json.dumps(n) for n in modules) + "}"
    runtime = (HERE / "runtime.luau").read_text()
    scenario = (HERE / "heldouts/upstream-rbxutil-tests.luau").read_text()
    script = ("local run=(function()\n"+runtime+"\nend)()\nlocal tests=(function()\n"+scenario
              +"\nend)()\nrun("+listing+',tests,"rbxutil",{})\n')
    output = {}
    with tempfile.TemporaryDirectory(prefix="luvex-rbxutil-tests-") as tmp:
        root = Path(tmp)
        boot, source = root / "boot.luac", root / "boot.luau"
        source.write_text(script)
        compile_to(compiler, source, boot, "O0g1")
        for name, sha in lock["source_sha256"].items():
            blob = checked(upstream / name, sha)
            if name in optional:
                src = root / "upstream" / name
                src.parent.mkdir(parents=True, exist_ok=True)
                src.write_bytes(blob)
        for profile in PROFILES:
            scope = root / profile
            original, rebuilt = scope / "original-tests", scope / "rebuilt-tests"
            test_digests = {}
            for name in sorted(optional):
                original_file = original / (name + ".luac")
                compile_to(compiler, root / "upstream" / name, original_file, profile)
                if name in specs:
                    new_source = scope / "decompiled.luau"
                    new_source.write_bytes(subprocess.check_output(
                        ["node", engine / "dist/cli.js", "decompile", original_file], timeout=25))
                    new_bytecode = rebuilt / (name + ".luac")
                    compile_to(compiler, new_source, new_bytecode, profile)
                    test_digests[name] = (digest(original_file.read_bytes()), digest(new_bytecode.read_bytes()))
            traces = {}
            for side, rebuild_tests in LANES:
                label = f"{side}-production." + ("rebuilt-tests" if rebuild_tests else "original-tests")
                directory = scope / label
                for name in names:
                    row = assets[profile, name]
                    data_side = ("rebuilt" if rebuild_tests else "original") if name in specs else side
                    field = "rebuilt_sha256" if data_side == "rebuilt" and "rebuilt_sha256" in row else "bytecode_sha256"
                    module = "rbxutil/" + name + ".luac"
                    target = directory / module
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(checked(report_path.parent / profile / data_side / module, row[field]))
                    if name in specs:
                        if row["source_sha256"] != lock["source_sha256"][name]:
                            raise ValueError("scored RbxUtil test source differs from the pin")
                        test_digests[name] = (row["bytecode_sha256"], row["rebuilt_sha256"])
                for name in optional:
                    target = directory / "rbxutil" / (name + ".luac")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.symlink_to((rebuilt if rebuild_tests and name in specs else original) / (name + ".luac"))
                result = subprocess.run([host, boot, directory], capture_output=True, timeout=35)
                if save:
                    (save / f"{profile}.{label}.stdout").write_bytes(result.stdout)
                    (save / f"{profile}.{label}.stderr").write_bytes(result.stderr)
                if result.returncode or result.stderr:
                    raise ValueError(f"{profile}/{label}: {result.stderr.decode(errors='replace')}")
                lines = result.stdout.splitlines()
                coverage = {l[8:].decode() for l in lines if l.startswith(b"COVERED\t")}
                if (not all(lines.count(summary) == 1 for summary in SUMMARY) or lines.count(ERRORS) != 1
                    or lines[-1:] != [b"DONE"] or coverage != expected):
                    raise ValueError(f"{profile}/{label}: unexpected pass or module inventory")
                traces[label] = result.stdout
            if len(set(traces.values())) != 1:
                raise ValueError(f"{profile}: upstream test outputs differ")
            output[profile] = {"cases": lock["cases"], "loaded": sorted(expected),
                               "stdout_sha256": {lane:digest(value) for lane,value in traces.items()},
                               "test_bytecode_sha256": test_digests}
    return {"engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_path.read_bytes()),
            "host_sha256": digest(host.read_bytes()), "upstream_revision": revision, "profiles": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("results", "upstream", "compiler", "host", "engine"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    args = parser.parse_args()
    try:
        save = args.save_traces.resolve() if args.save_traces else None
        if save:
            save.mkdir(parents=True, exist_ok=True)
        print(json.dumps(replay(args.results.resolve(), args.upstream.resolve(), args.compiler.resolve(),
                                args.host.resolve(), args.engine.resolve(), save), indent=2))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
