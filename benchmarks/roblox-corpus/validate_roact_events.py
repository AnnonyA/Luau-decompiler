#!/usr/bin/env python3
"""Replay Roact event/default-value and renderer specs on bounded host models."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from validate_roact_specs import HERE, PROFILES, digest

REPLAYS = {
    "events": (("src/SingleEventManager.spec", "src/getDefaultInstanceProperty.spec"),
               "upstream-roact-events.luau", 16, 27),
    "renderer": (("src/RobloxRenderer.spec",), "upstream-roact-renderer.luau", 34, 136),
}


def replay(report_path, compiler, host, save, replay_name, check_callsites=False, check_component_site=False, check_update_site=False, check_setstate_joins=False):
    suites, fixture_name, cases, assertions = REPLAYS[replay_name]
    summary = b"OBS\troact.spec.summary\t5\t%d\t%d\t0\t%d\t0" % (len(suites), cases, assertions)
    report = json.loads(report_path.read_bytes())
    lock = json.loads((HERE / "heldouts/upstream-roact-specs.json").read_bytes())
    revision = next((x["revision"] for x in report["upstream"] if x["id"] == "roact"), None)
    if revision != lock["revision"] or report["engine_dirty"] is not False:
        raise ValueError("unexpected Roact revision or dirty scored engine")
    if digest(compiler.read_bytes()) != report["compiler_sha256"]:
        raise ValueError("expected the scored report's exact compiler")
    names = sorted("roact/" + module for module in lock["files"])
    selected = {"roact/" + name + ".lua" for name in suites}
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
    adapter_name = "upstream-roact-renderer-adapter.luau" if replay_name == "renderer" else "upstream-roact-specs.luau"
    adapter = (HERE / "heldouts" / adapter_name).read_text()
    fixture = (HERE / "heldouts" / fixture_name).read_text()
    after_suite = "return suite(root, requireModule, emit)"
    expected_site = (b'OBS\troact.renderer.shared-site\t2\ttrue\t'
                     b'{1="event:event:attached",2="change:renamed"}')
    probes = []
    if check_callsites:
        probes.append("native-roact-renderer-callsites.luau")
    if check_component_site:
        probes.append("native-roact-component-callsites.luau")
    if check_update_site:
        probes.append("native-roact-update-callsites.luau")
    if check_setstate_joins:
        probes.append("native-roact-setstate-joins.luau")
    if probes:
        after_suite = "suite(root, requireModule, emit)\n" + "\n".join(
            (HERE / "heldouts" / probe).read_text() for probe in probes
        )
    program = ("local run=(function()\n"+runtime+"\nend)()\nlocal suiteNames="+render(suites)
               +"\nlocal suite=(function()\n"+adapter+"\nend)()\n"
               +"local function tests(root, requireModule, emit, runtime)\n"+fixture
               +"\n"+after_suite+"\nend\nrun("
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
            if (not selected <= modules or not modules <= set(names) or lines.count(summary) != 1
                or lines[-1:] != [b"DONE"] or sum(l.startswith(b"OBS\troact.spec.case\t") for l in lines) != cases
                or sum(l.startswith(b"OBS\troact.spec.assertion\t") for l in lines) != assertions):
                raise ValueError(f"{profile}: incomplete event/default-property traces")
            if check_callsites and lines.count(expected_site) != 1:
                raise ValueError(f"{profile}: renderer call-site witness not observed")
            if check_component_site and sum(l.startswith(b"OBS\troact.setstate.shared-site\t2\ttrue\t") for l in lines) != 1:
                raise ValueError(f"{profile}: component call-site witness not observed")
            if check_update_site and sum(l.startswith(b"OBS\troact.update.shared-site\t2\ttrue\t") for l in lines) != 1:
                raise ValueError(f"{profile}: update call-site witness not observed")
            if check_setstate_joins and sum(l.startswith(b"OBS\troact.setstate.nil-phi\t4\ttrue\ttrue\t") for l in lines) != 1:
                raise ValueError(f"{profile}: setState join witness not observed")
            result[profile] = {"cases": cases, "assertions": assertions, "loaded": sorted(modules),
                               "stdout_sha256": digest(traces[0])}
    return {"engine_base_commit": report["engine_base_commit"], "report_sha256": digest(report_path.read_bytes()),
            "host_sha256": digest(host.read_bytes()), "upstream_revision": revision, "profiles": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("results", "compiler", "host"):
        parser.add_argument("--" + flag, type=Path, required=True)
    parser.add_argument("--save-traces", type=Path)
    parser.add_argument("--suite", choices=REPLAYS, default="events")
    parser.add_argument("--check-callsites", action="store_true",
                        help="add the renderer event/allocation call-site check")
    parser.add_argument("--check-component-site", action="store_true",
                        help="add the mounted/updated setState derivation observer")
    parser.add_argument("--check-update-site", action="store_true",
                        help="add the shared state/props update derivation observer")
    parser.add_argument("--check-setstate-joins", action="store_true",
                        help="add the returning diagnostic and nil-operand observers")
    args = parser.parse_args()
    if (args.check_callsites or args.check_component_site or args.check_update_site or args.check_setstate_joins) and args.suite != "renderer":
        parser.error("call-site observers require --suite renderer")
    try:
        save = args.save_traces.resolve() if args.save_traces else None
        if save:
            save.mkdir(parents=True, exist_ok=True)
        print(json.dumps(replay(args.results.resolve(), args.compiler.resolve(), args.host.resolve(), save, args.suite, args.check_callsites, args.check_component_site, args.check_update_site, args.check_setstate_joins), indent=2))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
