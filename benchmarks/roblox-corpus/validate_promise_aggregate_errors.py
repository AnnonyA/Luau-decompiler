"""Compare sealed Promise aggregate diagnostics independently of upstream assertions."""

import argparse
import itertools
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from validate_promise_specs import checked, digest


PIN = "2c6f433903275e689ba1d48402d4a9d6fdc605a5"
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
MODULE = "lib/init.lua"
ERRORS = set(itertools.product(("all", "race"), ("upstream-nonarray", "non-promise-element", "non-table")))
HERE = Path(__file__).resolve().parent


def observables(output):
    lines = output.splitlines()
    errors = set()
    valid = 0
    covered = set()
    for line in lines:
        if line.startswith(b"OBS\tpromise.aggregate.error\t5\t"):
            _, _, _, name, kind, arity, ok, error = line.split(b"\t", 7)
            pair = json.loads(name), json.loads(kind)
            message = json.loads(error)
            if pair not in ERRORS or pair in errors or arity != b"2" or ok != b"false" or not isinstance(message, str) or not message:
                raise ValueError(f"Invalid caught diagnostic: {line!r}")
            errors.add(pair)
        elif line.startswith(b"OBS\tpromise.aggregate.valid\t3\t"):
            valid += 1
        elif line.startswith(b"COVERED\t"):
            covered.add(line)
        elif line != b"DONE":
            raise ValueError(f"Unexpected host observation: {line!r}")
    if errors != ERRORS or valid != 1 or covered != {b"COVERED\tpromise/lib/init.lua"} or lines.count(b"DONE") != 1 or lines[-1:] != [b"DONE"]:
        raise ValueError("Missing or extra Promise aggregate observations")


def execute(report_path, compiler, host, save):
    raw_report = report_path.read_bytes()
    report = json.loads(raw_report)
    pin = next((p["revision"] for p in report["upstream"] if p["id"] == "promise"), None)
    if pin != PIN or report["engine_dirty"] is not False:
        raise ValueError("Expected a clean report for the pinned Promise source")
    checked(compiler, report["compiler_sha256"])
    rows = [r for r in report["rows"] if r["project"] == "promise" and r["file"] == MODULE]
    by_profile = {r["profile"]: r for r in rows}
    if len(rows) != len(PROFILES) or set(by_profile) != set(PROFILES):
        raise ValueError("Unexpected or duplicated Promise aggregate bytecode roster")

    runtime = (HERE / "runtime.luau").read_text()
    scenario = (HERE / "heldouts/promise-aggregate-errors.luau").read_text()
    boot_text = (f'local run=(function()\n{runtime}\nend)()\nlocal scenario=(function()\n{scenario}\nend)()\n'
                 'run({"promise/lib/init.lua"}, scenario, "promise", {})\n')
    output = {}
    with TemporaryDirectory(prefix="luvex-native-promise-aggregate-") as tmp:
        source = Path(tmp) / "boot.luau"
        source.write_text(boot_text)
        boot = source.with_suffix(".luac")
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=20))
        for profile in PROFILES:
            row = by_profile[profile]
            traces = []
            inputs = {}
            for side, key in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                lane = report_path.parent / profile / side
                checked(lane / "promise" / (MODULE + ".luac"), row[key])
                inputs[side] = row[key]
                run = subprocess.run([host, boot, lane], capture_output=True, timeout=20)
                if save:
                    (save / f"{profile}.{side}.stdout").write_bytes(run.stdout)
                    (save / f"{profile}.{side}.stderr").write_bytes(run.stderr)
                if run.returncode or run.stderr:
                    raise ValueError(f"{profile}/{side}: {run.stderr.decode(errors='replace')}")
                observables(run.stdout)
                traces.append(run.stdout)
            if traces[0] != traces[1]:
                raise ValueError(f"{profile}: Promise aggregate behavior differs")
            output[profile] = {"expected_errors": len(ERRORS), "valid_aggregates": 1,
                               "trace_sha256": digest(traces[0]), "sealed_inputs": inputs}
    return {"scope": "independent aggregate diagnostics; does not change upstream counts or frozen scoring",
            "engine_base_commit": report["engine_base_commit"], "report_sha256": digest(raw_report),
            "host_sha256": digest(host.read_bytes()), "scenario_sha256": digest(scenario.encode()),
            "runtime_sha256": digest(runtime.encode()), "upstream_revision": pin, "profiles": output}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ("results", "compiler", "host"):
        parser.add_argument("--" + argument, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    args = parser.parse_args()
    if args.save_traces:
        args.save_traces.mkdir()
    print(json.dumps(execute(args.results.resolve(), args.compiler.resolve(),
                             args.host.resolve(), args.save_traces), indent=2))


if __name__ == "__main__":
    main()
