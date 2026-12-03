"""Original and rebuilt Promise upstream specs in four sealed bytecode lanes."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import re
import subprocess

def digest(blob):
    return hashlib.sha256(blob).hexdigest()

def checked(path, sha):
    blob = path.read_bytes()
    if digest(blob) != sha:
        raise ValueError(f"Unsealed bytecode: {path}")
    return blob

def execute(report_path, here, runtime_path, compiler, host, logs):
    report = json.loads(report_path.read_bytes())
    if report["engine_dirty"] is not False:
        raise ValueError("Expected a clean sealed run")
    pin = next(p["revision"] for p in report["upstream"] if p["id"] == "promise")
    if pin != "2c6f433903275e689ba1d48402d4a9d6fdc605a5":
        raise ValueError("Unexpected upstream version")
    checked(compiler, report["compiler_sha256"])
    main, spec = "lib/init.lua", "lib/init.spec.lua"
    files = (main, spec)
    profiles = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")
    rows = {(r["profile"], r["file"]): r for r in report["rows"] if r["project"] == "promise"}
    if set(rows) != {(p, f) for p in profiles for f in files}:
        raise ValueError("Unexpected sealed Promise roster")
    failing = {
        (11, "Promise.new/should preserve stack traces of resolve-chained promises"):
            b"expectation:truthy",
        (36, "Promise:cancel/should close the promise thread"):
            b"cannot resume dead coroutine",
        (54, "Promise.all/should error if a non-array table is passed in"):
            b"expectation:truthy",
        (64, "Promise.race/should error if a non-array table is passed in"):
            b"expectation:truthy",
    }
    scenario = (here / "heldouts/upstream-promise-spec.luau").read_text()
    runtime = runtime_path.read_text()
    harness = ('local run=(function()\n' + runtime + '\nend)()\nlocal scenario=(function()\n' +
               scenario + '\nend)()\nrun({"promise/lib/init.lua","promise/lib/init.spec.lua"}, scenario, "promise", {})')
    field = {"original": "bytecode_sha256", "rebuilt": "rebuilt_sha256"}
    output = {}
    with TemporaryDirectory(prefix="luvex-native-upstream-promise-") as tmp:
        root = Path(tmp)
        source = root / "boot.luau"
        source.write_text(harness)
        boot = source.with_suffix(".luac")
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=20))
        for profile in profiles:
            raw = {}
            observed = []
            source_digests = {f: {side: rows[profile, f][field[side]] for side in field} for f in files}
            for production, selected_spec in (("original", "original"), ("original", "rebuilt"),
                                                ("rebuilt", "original"), ("rebuilt", "rebuilt")):
                label = f"{production}-production.{selected_spec}-spec"
                lane = root / profile / label
                for f, side in ((main, production), (spec, selected_spec)):
                    rel = Path("promise") / (f + ".luac")
                    target = lane / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(checked(report_path.parent / profile / side / rel, source_digests[f][side]))
                run = subprocess.run([host, boot, lane], capture_output=True, timeout=20)
                if logs:
                    (logs / f"{profile}.{label}.stdout").write_bytes(run.stdout)
                    (logs / f"{profile}.{label}.stderr").write_bytes(run.stderr)
                if run.returncode or run.stderr:
                    raise ValueError(f"{profile}/{label}: {run.stderr.decode(errors='replace')}")
                lines = run.stdout.splitlines()
                out, cases, seen_failed = [], [], set()
                for line in lines:
                    if line.startswith(b"OBS\tdiagnostic.failure\t3\t"):
                        _, _, _, idx, name, message = line.split(b"\t", 5)
                        case = int(idx), json.loads(name)
                        text = json.loads(message).encode()
                        if case not in failing or not text.endswith(failing[case]) or case in seen_failed:
                            raise ValueError(f"{profile}/{label}: unexpected original/rebuilt case failure: {line!r}")
                        seen_failed.add(case)
                        # Pin each unsupported reason and case. Do not compare error line
                        # numbers on the four outcomes that fail even in the original host.
                        text = re.sub(rb"^[^\n:]+:\d+: ", b"", text)
                        if text != failing[case]:
                            raise ValueError(f"{profile}/{label}: changed diagnostics for {case}")
                        out.append(b"\t".join(line.split(b"\t", 5)[:5]) + b"\t" + text)
                    elif line.startswith(b"OBS\tupstream.promise.complete\t4\t"):
                        _, _, _, idx, name, status, n = line.split(b"\t")
                        case=(int(idx), json.loads(name), json.loads(status), int(n))
                        cases.append(case)
                        if case[2] == "passed":
                            out.append(line)
                        else:
                            out.append(b"\t".join(line.split(b"\t")[:-1]))
                    elif not line.startswith(b"OBS\tupstream.promise.summary\t4\t"):
                        out.append(line)
                if [x[0] for x in cases] != list(range(1,109)) or len({x[1] for x in cases}) != 108:
                    raise ValueError(f"{profile}/{label}: incomplete, reordered, or duplicated case inventory")
                good = [x for x in cases if x[2] == "passed"]
                if (len(good) != 104 or any(x[3]<1 for x in good) or seen_failed != set(failing) or
                        {(x[0],x[1]) for x in cases if x[2] == "failed"} != set(failing)):
                    raise ValueError(f"{profile}/{label}: incorrect case or assertion inventory")
                if {x for x in lines if x.startswith(b"COVERED\t")} != {b"COVERED\tpromise/lib/init.lua",b"COVERED\tpromise/lib/init.spec.lua"} or lines[-1:] != [b"DONE"]:
                    raise ValueError(f"{profile}/{label}: unexpected module coverage")
                summary = [x for x in lines if x.startswith(b"OBS\tupstream.promise.summary\t4\t")]
                if summary != [b'OBS\tupstream.promise.summary\t4\t108\t1\t{"failed"=4,"passed"=104}\t'+
                               str(sum(x[3] for x in cases)).encode()]:
                    raise ValueError(f"{profile}/{label}: different totals: {summary!r}")
                observed.append(b"\n".join(out))
                raw[label] = digest(run.stdout)
            if len(set(observed)) != 1:
                raise ValueError(f"{profile}: the four production/spec lanes differ")
            output[profile] = {"passing_native_specs": 104, "passing_spec_assertions": sum(x[3] for x in good),
                               "baseline_host_failures": 4, "upstream_skips": 1,
                               "sealed_bytecode_sha256": source_digests, "raw_sha256": raw,
                               "aligned_sha256": digest(observed[0])}
    return {"scope": "upstream Promise spec replay with deterministic host; not counted by the source benchmark",
            "engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_path.read_bytes()),
            "scenario_sha256": digest(scenario.encode()), "runtime_sha256": digest(runtime.encode()),
            "host_sha256": digest(host.read_bytes()), "upstream_revision": pin,
            "baseline_host_failures": [{"case": n, "name": name, "reason": why.decode()} for (n,name),why in failing.items()],
            "profiles": output}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("results", "compiler", "host"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path, help="New directory for unmodified stdout/stderr")
    args = parser.parse_args()
    if args.save_traces:
        args.save_traces.mkdir()
    here = Path(__file__).resolve().parent
    print(json.dumps(execute(args.results.resolve(), here, here / "runtime.luau",
                            args.compiler.resolve(), args.host.resolve(), args.save_traces), indent=2))


if __name__ == "__main__":
    main()
