#!/usr/bin/env python3
"""Check Comm middleware and Promise arity against sealed native bytecode."""
import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
EXTRA = {"rbxutil/modules/option/init.luau", "rbxutil/modules/signal/init.luau", "promise/lib/init.lua"}
LABELS = ("raw", "server-denied", "client-outbound", "client-inbound-sync",
          "client-inbound-promise", "open-promise", "error-identity")
ALIASES = [["rbxutil/modules", "Signal", "rbxutil/modules/signal"],
           ["rbxutil/modules", "Option", "rbxutil/modules/option"],
           ["rbxutil/modules", "Promise", "promise/lib"]]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, required=True, help="clean, sealed corpus results.json")
    parser.add_argument("--compiler", type=Path, required=True, help="compiler recorded by the corpus result")
    parser.add_argument("--host", type=Path, required=True, help="native corpus host")
    parser.add_argument("--server-matrix", action="store_true",
                        help="replay all four server middleware combinations")
    args = parser.parse_args()
    results, compiler, host = (x.resolve() for x in (args.results, args.compiler, args.host))
    manifest = json.loads(results.read_text())
    if manifest.get("engine_dirty") is not False or sha(compiler.read_bytes()) != manifest.get("compiler_sha256"):
        parser.error("expected the exact compiler and a clean sealed report")
    paths = {}
    for row in manifest["rows"]:
        path = f"{row['project']}/{row['file']}"
        if (path.startswith("rbxutil/modules/comm/") and ".test." not in path) or path in EXTRA:
            key = (row["profile"], path)
            if key in paths:
                parser.error("duplicate sealed fixture")
            paths[key] = row
    inventory = sorted({path for _, path in paths})
    if not EXTRA.issubset(inventory) or set(paths) != {(p, f) for p in PROFILES for f in inventory}:
        parser.error("incomplete fixed profile inventory")
    files = "{" + ",".join(json.dumps(x) for x in inventory) + "}"
    aliases = "{" + ",".join("{" + ",".join(json.dumps(x) for x in alias) + "}" for alias in ALIASES) + "}"
    fixture = "server-comm-matrix.luau" if args.server_matrix else "comm.luau"
    expected_labels = ("comm-matrix.flags", "comm-matrix.raw", "comm-matrix.inbound",
                       "comm-matrix.outbound", "comm-matrix.both", "comm-matrix.denied",
                       "comm-matrix.throws") if args.server_matrix else tuple("comm."+label for label in LABELS)
    contents = ("local run = (function()\n" + (HERE / "runtime.luau").read_text() + "\nend)()\n"
                "local scenario = (function()\n" + (HERE / "heldouts" / fixture).read_text() + "\nend)()\n"
                f'run({files}, scenario, "rbxutil", {aliases})\n')
    verified = []
    with tempfile.TemporaryDirectory(prefix="comm-middleware-heldout-") as temp:
        source, boot = Path(temp) / "boot.luau", Path(temp) / "boot.luac"
        source.write_text(contents)
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=25))
        for profile in PROFILES:
            results_by_side = []
            for side, key in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                root = results.parent / profile / side
                for file in inventory:
                    expected = paths[(profile, file)].get(key)
                    if not expected or sha((root / (file + ".luac")).read_bytes()) != expected:
                        parser.error(f"unsealed {profile}/{side}/{file}")
                child = subprocess.run([host, boot, root], capture_output=True, timeout=25)
                if child.returncode:
                    raise RuntimeError(f"{profile}/{side}: {child.stderr.decode(errors='replace')}")
                results_by_side.append((child.stdout, child.stderr))
            stdout = results_by_side[0][0]
            lines = stdout.decode().splitlines()
            labels = tuple(line.split("\t")[1] for line in lines if line.startswith("OBS\t"))
            covered = sorted(line.split("\t", 1)[1] for line in lines if line.startswith("COVERED\t"))
            if (results_by_side[0] != results_by_side[1] or labels != expected_labels
                or covered != inventory or not lines or lines[-1] != "DONE"):
                raise RuntimeError(f"{profile}: incomplete or differing split-realm trace")
            verified.append({"profile": profile, "trace_sha256": sha(stdout),
                             "observations": len(labels), "modules_executed": len(covered)})
    scope = "four-mode server Comm middleware mock, outside frozen corpus scoring" if args.server_matrix else \
        "headless Comm middleware mock, outside frozen corpus scoring"
    print(json.dumps({"scope": scope,
                      "engine": manifest["engine_base_commit"], "profiles": verified}, indent=2))


if __name__ == "__main__":
    main()
