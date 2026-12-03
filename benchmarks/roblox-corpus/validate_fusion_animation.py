#!/usr/bin/env python3
"""Replay Fusion animation update paths using the official Luau host."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from validate_fusion_specs import HERE, PROFILES, checked, compile_to, digest, inventory

REQUIRED = {"fusion/src/" + name + ".luau" for name in (
    "init", "Animation/Spring", "Animation/Tween", "Animation/ExternalTime", "Animation/Stopwatch"
)}
LABELS = (b"OBS\tfusion.spring.native-sites\t6\ttrue\ttrue\ttrue\ttrue\t",
          b"OBS\tfusion.tween.native-sites\t4\ttrue\ttrue\t",
          b"OBS\tfusion.tween.pause-site\t2\ttrue\ttrue")


def replay(report_path, compiler, host, save, nan_motion=False):
    report = json.loads(report_path.read_bytes())
    locked = json.loads((HERE / "heldouts/upstream-fusion-specs.json").read_bytes())
    rows, paths = inventory(report, locked)
    if report.get("engine_dirty") is not False:
        raise ValueError("expected a clean corpus report")
    checked(compiler, report["compiler_sha256"])
    names = ["fusion/" + p for p in paths]
    if not REQUIRED <= set(names):
        raise ValueError("animation modules missing from the corpus")
    runtime = (HERE / "runtime.luau").read_text()
    filename = "native-fusion-spring-nan-motion.luau" if nan_motion else "native-fusion-animation-sites.luau"
    labels = (b"OBS\tfusion.spring.nan-motion\t3\ttrue\ttrue\tfalse",) if nan_motion else LABELS
    fixture = (HERE / "heldouts" / filename).read_text()
    listing = "{" + ", ".join(json.dumps(name) for name in names) + "}"
    text = ("local run=(function()\n"+runtime+"\nend)()\nlocal test=(function()\n"+fixture
            +"\nend)()\nrun("+listing+',test,"fusion",{})\n')
    profiles = {}
    with tempfile.TemporaryDirectory(prefix="luvex-fusion-animation-") as temp:
        src, boot = Path(temp) / "boot.luau", Path(temp) / "boot.luac"
        src.write_text(text)
        compile_to(compiler, src, boot, "O0g1")
        for profile in PROFILES:
            traces = {}
            for side, key in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                directory = report_path.parent / profile / side
                for path in paths:
                    checked(directory / ("fusion/" + path + ".luac"), rows[profile, path][key])
                proc = subprocess.run([host, boot, directory], capture_output=True, timeout=30)
                if save:
                    (save / f"{profile}-{side}.stdout").write_bytes(proc.stdout)
                    (save / f"{profile}-{side}.stderr").write_bytes(proc.stderr)
                if proc.returncode or proc.stderr:
                    raise ValueError(f"{profile}/{side}: {proc.stderr.decode(errors='replace')}")
                traces[side] = proc.stdout
            if traces["original"] != traces["rebuilt"]:
                raise ValueError(f"{profile}: animation traces differ")
            lines = traces["original"].splitlines()
            observations = tuple(l for l in lines if l.startswith(b"OBS\t"))
            covered = {l[8:].decode() for l in lines if l.startswith(b"COVERED\t")}
            if (len(observations) != len(labels) or not all(l.startswith(prefix) for l,prefix in zip(observations,labels))
                or not REQUIRED <= covered or not covered <= set(names) or lines[-1:] != [b"DONE"]):
                raise ValueError(f"{profile}: incomplete animation trace")
            profiles[profile] = {"observations": len(observations), "modules_executed": len(covered),
                                 "stdout_sha256": digest(traces["original"])}
    return {"engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_path.read_bytes()),
            "host_sha256": digest(host.read_bytes()), "upstream_revision": locked["revision"], "profiles": profiles}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("results", "compiler", "host"):
        parser.add_argument("--" + flag, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    parser.add_argument("--nan-motion", action="store_true",
                        help="replay the same Spring warning site for both NaN motion routes")
    args = parser.parse_args()
    try:
        save = args.save_traces.resolve() if args.save_traces else None
        if save:
            save.mkdir(parents=True, exist_ok=True)
        print(json.dumps(replay(args.results.resolve(),args.compiler.resolve(),args.host.resolve(),save,args.nan_motion),indent=2))
    except (OSError,ValueError,subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
