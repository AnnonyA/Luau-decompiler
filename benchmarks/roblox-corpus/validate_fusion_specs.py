#!/usr/bin/env python3
"""Replay selected upstream Fusion specs on the unmodified TestEZ runner."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
LANES = (("original", False), ("rebuilt", False), ("original", True), ("rebuilt", True))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, sha):
    data = path.read_bytes()
    if digest(data) != sha:
        raise ValueError(f"unsealed artifact: {path}")
    return data


def compile_to(compiler, source, output, profile):
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(subprocess.check_output(
        [compiler, "--binary", "-" + profile[:2], "-" + profile[2:], source],
        timeout=25,
    ))


def inventory(report, locked):
    revision = next((package["revision"] for package in report["upstream"] if package["id"] == "fusion"), None)
    if revision != locked["revision"]:
        raise ValueError("unexpected Fusion revision")
    rows = {(row["profile"], row["file"]): row for row in report["rows"] if row["project"] == "fusion"}
    files = sorted({file for _, file in rows})
    if set(rows) != {(profile, file) for profile in PROFILES for file in files} or len(rows) != sum(
        row["project"] == "fusion" for row in report["rows"]
    ):
        raise ValueError("missing or duplicate Fusion profile artifacts")
    return rows, files


def validate_trace(stdout, coverage, locked):
    lines = stdout.splitlines()
    counts = Counter(line.split(b"\t", 2)[1] for line in lines if line.startswith(b"OBS\t"))
    summary = b"OBS\tfusion.spec.summary\t4\t%d\t%d\t0\t0" % (len(locked["specs"]), locked["selected_cases"])
    observed = {line[8:].decode() for line in lines if line.startswith(b"COVERED\t")}
    if (lines.count(summary) != 1 or lines[-1:] != [b"DONE"]
        or counts[b"fusion.spec.case"] != locked["selected_cases"]
        or len(observed) != locked["loaded_modules"] or observed != coverage):
        raise ValueError("incomplete TestEZ case or loaded-module trace")


def replay(report_path, upstream, compiler, host, engine, save):
    locked = json.loads((HERE / "heldouts/upstream-fusion-specs.json").read_bytes())
    report = json.loads(report_path.read_bytes())
    if report.get("engine_dirty") is not False:
        raise ValueError("Fusion replay requires a clean scored engine")
    if not report.get("compiler_sha256") or not report.get("engine_cli_sha256"):
        raise ValueError("missing sealed compiler or engine digest")
    checked(compiler, report["compiler_sha256"])
    checked(engine / "dist/cli.js", report["engine_cli_sha256"])
    rows, files = inventory(report, locked)
    specs = set(locked["specs"])
    suite_roots = [name.rsplit(".", 1)[0] for name in locked["specs"]]
    assert specs <= locked["files"].keys() and len(specs) == 11
    assert not set(files) & locked["files"].keys()
    encode = lambda sequence: "{" + ", ".join(json.dumps(v) for v in sequence) + "}"
    module_names = ["fusion/" + name for name in sorted(set(files) | locked["files"].keys())]
    boot = ("local run=(function()\n" + (HERE / "runtime.luau").read_text() + "\nend)()\n"
            + "local suiteFiles=" + encode(suite_roots) + "\n"
            + "local tests=(function()\n" + (HERE / "heldouts/upstream-fusion-specs.luau").read_text()
            + "\nend)()\nrun(" + encode(module_names) + ',tests,"fusion",{})\n')
    result = {}
    with tempfile.TemporaryDirectory(prefix="luvex-fusion-specs-") as tmp:
        scratch = Path(tmp)
        boot_source, boot_bytes = scratch / "boot.luau", scratch / "boot.luac"
        boot_source.write_text(boot)
        compile_to(compiler, boot_source, boot_bytes, "O0g1")
        # Sealed source bytes are copied once so subsequent compile lanes use the same input.
        sources = scratch / "sources"
        for name, sha in locked["files"].items():
            source = sources / name
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_bytes(checked(upstream / name, sha))
        for profile in PROFILES:
            scope = scratch / profile
            original = scope / "original-tests"
            rebuilt = scope / "rebuilt-specs"
            test_digests = {}
            for name in sorted(locked["files"]):
                bytecode = original / (name + ".luac")
                compile_to(compiler, sources / name, bytecode, profile)
                if name in specs:
                    source = scope / "decompiled-spec.luau"
                    source.write_bytes(subprocess.check_output(
                        ["node", engine / "dist/cli.js", "decompile", bytecode], timeout=25,
                    ))
                    new_bytes = rebuilt / (name + ".luac")
                    compile_to(compiler, source, new_bytes, profile)
                    test_digests[name] = {"original": digest(bytecode.read_bytes()), "rebuilt": digest(new_bytes.read_bytes())}
            traces = []
            coverage = None
            for side, replace_specs in LANES:
                label = f"{side}-production." + ("rebuilt-specs" if replace_specs else "original-specs")
                directory = scope / label
                for name in files:
                    row = rows[profile, name]
                    field = "bytecode_sha256" if side == "original" else "rebuilt_sha256"
                    path = f"fusion/{name}.luac"
                    bytecode = report_path.parent / profile / side / path
                    target = directory / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(checked(bytecode, row[field]))
                for name in locked["files"]:
                    source = rebuilt if replace_specs and name in specs else original
                    target = directory / "fusion" / (name + ".luac")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.symlink_to(source / (name + ".luac"))
                proc = subprocess.run([host, boot_bytes, directory], capture_output=True, timeout=45)
                if save:
                    (save / f"{profile}-{label}.stdout").write_bytes(proc.stdout)
                    (save / f"{profile}-{label}.stderr").write_bytes(proc.stderr)
                if proc.returncode or proc.stderr:
                    raise ValueError(f"{profile}/{label}: {proc.stderr.decode(errors='replace')}")
                if coverage is None:
                    coverage = {line[8:].decode() for line in proc.stdout.splitlines() if line.startswith(b"COVERED\t")}
                    if not coverage <= set(module_names) or not {"fusion/" + name for name in specs} <= coverage:
                        raise ValueError("unexpected loaded-module inventory")
                validate_trace(proc.stdout, coverage, locked)
                traces.append((label, proc.stdout))
            if any(trace != traces[0][1] for _, trace in traces[1:]):
                raise ValueError(f"{profile}: exact Fusion TestEZ traces differ")
            result[profile] = {
                "cases": locked["selected_cases"], "suites": len(specs), "loaded": sorted(coverage),
                "stdout_sha256": {label: digest(trace) for label, trace in traces}, "spec_bytecode_sha256": test_digests,
            }
    return {"report_sha256": digest(report_path.read_bytes()),
            "compiler_sha256": report["compiler_sha256"], "host_sha256": digest(host.read_bytes()),
            "engine_cli_sha256": report["engine_cli_sha256"], "engine_base_commit": report["engine_base_commit"],
            "upstream_revision": locked["revision"], "profiles": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument("--upstream", type=Path, required=True, help="pinned Fusion checkout")
    parser.add_argument("--compiler", type=Path, required=True)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--engine", type=Path, required=True, help="built LUVEX checkout that produced the report")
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
