#!/usr/bin/env python3
"""Replay optional exact-byte compiler witnesses, outside the frozen score."""
import argparse
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PROFILES = ("O0g1", "O0g2", "O1g1", "O1g2", "O2g1", "O2g2")


@dataclass(frozen=True)
class Case:
    modules: tuple[str, ...]
    first: bytes
    last: bytes
    lines: int
    runtime: bool = False


ACTION_CREATOR = ("rodux/src/makeActionCreator.lua",)
CASES = {
    "native-fastcall-args": Case(ACTION_CREATOR, b"require", b"identical:assert", 0),
    "native-constructor-arguments": Case(ACTION_CREATOR, b"result\t", b"trace\t", 4),
    "native-return-select": Case(("fusion/src/Utility/isSimilar.luau",), b"OBS\tscalar\t", b"DONE", 8, True),
    "distinct-native-returns": Case(("rbxutil/modules/option/init.luau",), b"identity\t", b"filter\t", 8),
    "relative-index-role": Case(tuple(f"sift/src/Array/{n}.lua" for n in
                                      ("at", "removeIndex", "set", "insert", "slice")),
                                b"negative-access\t", b"holes\t", 9),
    "native-generic-vararg": Case(("sift/src/Array/removeIndices.lua",), b"ipairs\t", b"lookup\t", 12),
    "native-metatable-fields": Case(("goodsignal/src/init.lua",), b"names\t", b"instances\t", 4),
    "native-field-functions": Case(("roact/src/Logging.lua",), b"name\t", b"warn\t", 3),
    "native-keyed-order": Case(("roact/src/invalidSetStateMessages.lua",),
                               b"lookup-and-order\t", b"error-object\t", 4),
    "native-roact-shared-call-site": Case(
        ("roact/src/getDefaultInstanceProperty.lua", "roact/src/Symbol.lua"), b"same-place\t", b"effects\t", 2),
    "native-fusion-private-record": Case(
        ("fusion/src/State/For/init.luau",), b"constructed\t", b"discarded\t", 3),
    "native-fusion-debugger-guards": Case(
        ("fusion/src/ExternalDebug.luau", "fusion/src/Types.luau"), b"inactive\t", b"restored\t", 4),
    "native-sift-update-effects": Case(("sift/src/Array/update.lua", "sift/src/Dictionary/update.lua"),
                                       b"array.present\t", b"dictionary.default\t", 18),
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def validate(name, case, manifest, output, compiler, host):
    rows = {}
    for row in manifest["rows"]:
        module = row["project"] + "/" + row["file"]
        if module not in case.modules:
            continue
        key = (row["profile"], module)
        if key in rows:
            raise ValueError(f"{name}: duplicate artifact {key}")
        rows[key] = row
    if set(rows) != {(profile, module) for profile in PROFILES for module in case.modules}:
        raise ValueError(f"{name}: missing or unexpected profile artifacts")
    fixture = (HERE / "heldouts" / "compiler-semantics" / (name + ".luau")).read_text()
    if case.runtime:
        runtime = (HERE / "runtime.luau").read_text()
        fixture = ("local run=(function()\n" + runtime + "\nend)()\n"
                   + "local scenario=(function()\n" + fixture + "\nend)()\n"
                   + f'run({{{json.dumps(case.modules[0])}}},scenario,"fusion",{{}})\n')
    observations = {}
    with tempfile.TemporaryDirectory(prefix="compiler-semantics-") as tmp:
        source, boot = Path(tmp) / "boot.luau", Path(tmp) / "boot.luac"
        source.write_text(fixture)
        boot.write_bytes(subprocess.check_output([compiler, "--binary", "-O0", "-g1", source], timeout=25))
        for profile in PROFILES:
            traces = []
            for side, field in (("original", "bytecode_sha256"), ("rebuilt", "rebuilt_sha256")):
                root = output / profile / side
                for module in case.modules:
                    path = root / (module + ".luac")
                    if not rows[profile,module].get(field) or digest(path.read_bytes()) != rows[profile,module][field]:
                        raise ValueError(f"{name}/{profile}/{side}: unsealed artifact {module}")
                proc = subprocess.run([host, boot, root], capture_output=True, timeout=25)
                if proc.returncode:
                    raise ValueError(f"{name}/{profile}/{side}: {proc.stderr.decode(errors='replace')}")
                traces.append((proc.stdout, proc.stderr))
            if traces[0] != traces[1]:
                raise ValueError(f"{name}/{profile}: original and rebuilt traces differ")
            lines = traces[0][0].splitlines()
            count = case.lines or (24 if profile.startswith("O0") else 23)
            if (len(lines) != count or not lines[0].startswith(case.first) or not lines[-1].startswith(case.last)):
                raise ValueError(f"{name}/{profile}: incomplete trace")
            if case.runtime and (sum(line.startswith(b"OBS\t") for line in lines) != 6 or
                lines[-2] != ("COVERED\t" + case.modules[0]).encode()):
                raise ValueError(f"{name}/{profile}: incomplete native coverage")
            observations[profile] = {"lines": count, "stdout_sha256": digest(traces[0][0]),
                                     "stderr_sha256": digest(traces[0][1])}
    return observations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", required=True, type=Path)
    parser.add_argument("--compiler", required=True, type=Path)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--case", choices=tuple(CASES), action="append",
                        help="select a case; defaults to all optional cases")
    args = parser.parse_args()
    results, compiler, host = (x.resolve() for x in (args.results,args.compiler,args.host))
    manifest = json.loads(results.read_text())
    if manifest.get("engine_dirty") is not False or digest(compiler.read_bytes()) != manifest.get("compiler_sha256"):
        parser.error("expected a clean report and its exact compiler")
    try:
        observations = {name: validate(name, CASES[name], manifest, results.parent, compiler, host)
                        for name in dict.fromkeys(args.case or CASES)}
    except (ValueError, OSError, subprocess.SubprocessError) as failure:
        parser.exit(1, f"{failure}\n")
    print(json.dumps({"engine": manifest["engine_base_commit"],
                      "scope": "optional sealed-byte checks; no changes to frozen scoring",
                      "cases": observations}, indent=2))


if __name__ == "__main__":
    main()
