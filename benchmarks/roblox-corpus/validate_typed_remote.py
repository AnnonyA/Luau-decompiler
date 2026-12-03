#!/usr/bin/env python3
"""Replay selected remote modules in a headless mock, outside the frozen score."""
import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
LABELS = {
    "typed-remote": (
        "server-builders", "server-defaults", "client-existing",
        "mock-rpc", "mock-event-order", "client-rejections",
    ),
    "net": (
        "server-remote-cache", "mock-invoke-arity", "mock-event-order",
        "cleanup-life", "client-missing",
    ),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True, help="clean corpus results.json")
    parser.add_argument("--compiler", type=Path, required=True, help="compiler executable recorded by the run")
    parser.add_argument("--host", type=Path, required=True, help="native corpus host")
    parser.add_argument("--module", choices=tuple(LABELS), default="typed-remote")
    args = parser.parse_args()
    module_file = f"modules/{args.module}/init.luau"
    fixture = f"rbxutil/{module_file}"
    results, compiler, host = (x.resolve() for x in (args.results, args.compiler, args.host))
    manifest = json.loads(results.read_text())
    if manifest.get("engine_dirty") is not False or sha(compiler.read_bytes()) != manifest.get("compiler_sha256"):
        parser.error("expected a clean report and its exact compiler")
    rows = [r for r in manifest["rows"] if r["project"] == "rbxutil" and r["file"] == module_file]
    if len(rows) != len(PROFILES) or {r["profile"] for r in rows} != set(PROFILES):
        parser.error("expected exactly one sealed module artifact per fixed profile")
    harness = ("local run = (function()\n" + (HERE / "runtime.luau").read_text() + "\nend)()\n"
               "local scenario = (function()\n" + (HERE / "heldouts" / f"{args.module}.luau").read_text() + "\nend)()\n"
               f'run({{{json.dumps(fixture)}}}, scenario, "rbxutil", {{}})\n')
    verified = []
    with tempfile.TemporaryDirectory(prefix="remote-heldout-") as tmp:
        source, boot = Path(tmp) / "boot.luau", Path(tmp) / "boot.luac"
        source.write_text(harness)
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=25))
        for row in sorted(rows, key=lambda r: r["profile"]):
            observations = []
            for side, key in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                root = results.parent / row["profile"] / side
                target = root / (fixture + ".luac")
                if not row.get(key) or sha(target.read_bytes()) != row[key]:
                    parser.error(f"unsealed {side} bytecode: {row['profile']}")
                process = subprocess.run([host, boot, root], capture_output=True, timeout=25)
                if process.returncode:
                    raise RuntimeError(f"{row['profile']}/{side}: {process.stderr.decode(errors='replace')}")
                observations.append((process.stdout, process.stderr))
            stdout = observations[0][0]
            lines = stdout.decode().splitlines()
            labels = tuple(line.split("\t")[1] for line in lines if line.startswith("OBS\t"))
            if (observations[0] != observations[1] or labels != tuple(args.module + "." + k for k in LABELS[args.module])
                or lines[-2:] != ["COVERED\t" + fixture, "DONE"]):
                raise RuntimeError(f"{row['profile']}: incomplete or differing mock trace")
            verified.append({"profile": row["profile"], "trace_sha256": sha(stdout), "observations": len(labels)})
    print(json.dumps({"scope": f"{args.module} headless mock; no real Roblox networking or scoring change",
                      "engine": manifest["engine_base_commit"], "profiles": verified}, indent=2))


if __name__ == "__main__":
    main()
