#!/usr/bin/env python3
"""Replay seven upstream Promise specs on a sealed corpus run, without scoring them."""
import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

FIXTURES = ("lib/init.lua", "lib/init.spec.lua")
HERE = Path(__file__).resolve().parent


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True, help="sealed benchmark results.json")
    parser.add_argument("--compiler", type=Path, required=True, help="same Luau compiler binary recorded in results.json")
    parser.add_argument("--host", type=Path, required=True, help="native Luau corpus host")
    parser.add_argument("--empty-route-sites", action="store_true",
                        help="also compare the two empty Promise._all routes")
    args = parser.parse_args()
    results, compiler, host = (p.resolve() for p in (args.results, args.compiler, args.host))
    data = json.loads(results.read_text())
    if data.get("engine_dirty") is not False or checksum(compiler.read_bytes()) != data.get("compiler_sha256"):
        parser.error("results must describe a clean run with the provided compiler binary")
    rows = {(r["profile"], r["file"]): r for r in data["rows"]
            if r["project"] == "promise" and r["file"] in FIXTURES}
    profiles = sorted({r["profile"] for r in data["rows"]})
    if not profiles:
        parser.error("expected at least one sealed profile")
    runtime = (HERE / "runtime.luau").read_text()
    scenario = (HERE / "heldouts/promise-constructor.luau").read_text()
    if args.empty_route_sites:
        empty = (HERE / "heldouts/native-promise-empty-routes.luau").read_text()
        scenario = ("local upstream=(function()\n"+scenario+"\nend)()\n"
                    +"local empty=(function()\n"+empty+"\nend)()\n"
                    +"return function(...) upstream(...); empty(...) end")
    harness = ("local run = (function()\n" + runtime + "\nend)()\n"
               "local scenario = (function()\n" + scenario + "\nend)()\n"
               'run({"promise/lib/init.lua","promise/lib/init.spec.lua"}, scenario, "promise", {})\n')
    report = []
    with tempfile.TemporaryDirectory(prefix="promise-constructor-") as temp:
        source = Path(temp) / "boot.luau"
        source.write_text(harness)
        boot = source.with_suffix(".luac")
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=20))
        for profile in profiles:
            if profile not in {"O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2"}:
                parser.error(f"unexpected profile: {profile}")
            traces = []
            for side, field in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                root = results.parent / profile / side
                base = root / "promise"
                for fixture in FIXTURES:
                    expected = rows.get((profile, fixture), {}).get(field)
                    if not expected or checksum((base / (fixture + ".luac")).read_bytes()) != expected:
                        parser.error(f"unsealed {side} bytecode: {profile}/{fixture}")
                run = subprocess.run([host, boot, root], capture_output=True, timeout=25)
                if run.returncode:
                    raise RuntimeError(f"{profile}/{side}: {run.stderr.decode(errors='replace')}")
                traces.append((run.stdout, run.stderr))
            stdout, _ = traces[0]
            lines = stdout.splitlines()
            observations = [line for line in lines if line.startswith(b"OBS\tupstream.promise.spec\t")]
            if (traces[0] != traces[1] or len(observations) != 7 or b"DONE" not in lines
                    or not {b"COVERED\tpromise/lib/init.lua", b"COVERED\tpromise/lib/init.spec.lua"}.issubset(lines)):
                raise RuntimeError(f"{profile}: incomplete or differing heldout execution")
            if args.empty_route_sites and sum(l.startswith(b"OBS\tpromise.empty-route-site\t3\ttrue\t") for l in lines) != 1:
                raise RuntimeError(f"{profile}: missing Promise terminal call-site witness")
            report.append({"profile": profile, "tests": len(observations),
                           "assertions": sum(int(line.split(b"\t")[-1]) for line in observations),
                           "trace_sha256": checksum(stdout)})
    print(json.dumps({"scope": "native upstream constructor spec heldout; not part of corpus scoring",
                      "engine": data["engine_base_commit"], "profiles": report}, indent=2))


if __name__ == "__main__":
    main()
