"""Optional pinned React Luau signal replay, separate from the scored corpus."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
REVISION = "b658f53426892ea4e86ac16a0d368f966703590b"
SOURCE_SHA256 = "915b324448e39564cd6ad83f158e890fb1295c85a0c72cb36921e0b77255fb0d"
PRIMITIVES = (
    b"legacy\t1",
    b"pending\t20\t70",
    b"reentrant\t3\t1",
    b"throw\t1\ttrue",
)


def digest(content):
    return hashlib.sha256(content).hexdigest()


def compare_observations(original, rebuilt):
    if tuple(original.splitlines()) != PRIMITIVES:
        raise ValueError(f"Unexpected original observations: {original!r}")
    if original != rebuilt:
        raise ValueError(f"Different rebuilt observations: {rebuilt!r}")


def execute(engine, source, compiler, host, report, output):
    raw_report = report.read_bytes()
    state = json.loads(raw_report)
    head = subprocess.check_output(
        ["git", "-C", engine, "rev-parse", "HEAD"], encoding="utf-8", timeout=15
    ).strip()
    changed = subprocess.check_output(
        ["git", "-C", engine, "status", "--porcelain", "--untracked-files=no"], timeout=15
    )
    cli = engine / "dist/cli.js"
    if (state["engine_base_commit"] != head or state["engine_dirty"] is not False or changed
            or digest(cli.read_bytes()) != state["engine_cli_sha256"]):
        raise ValueError("Expected the same clean engine as the frozen report")
    if digest(compiler.read_bytes()) != state["compiler_sha256"] or digest(source.read_bytes()) != SOURCE_SHA256:
        raise ValueError("Unexpected compiler or pinned library bytes")
    bootstrap = HERE / "heldouts" / "react-signal.luau"
    output.mkdir(parents=True, exist_ok=True)

    def compile_module(path, opt, debug):
        return subprocess.check_output(
            [compiler, "--binary", "-" + opt, "-" + debug, path], timeout=35
        )

    boot = output / "bootstrap.luac"
    boot.write_bytes(compile_module(bootstrap, "O0", "g1"))
    profiles = {}
    for opt in ("O0", "O1", "O2"):
        for debug in ("g1", "g2"):
            profile = opt + debug
            original_dir = output / profile / "original"
            rebuilt_dir = output / profile / "rebuilt"
            original_dir.mkdir(parents=True, exist_ok=True)
            rebuilt_dir.mkdir(parents=True, exist_ok=True)
            native = original_dir / "signal.luac"
            native.write_bytes(compile_module(source, opt, debug))
            candidate = rebuilt_dir / "signal.luau"
            candidate.write_bytes(
                subprocess.check_output(["node", cli, "decompile", native], timeout=45)
            )
            rebuilt = rebuilt_dir / "signal.luac"
            rebuilt.write_bytes(compile_module(candidate, opt, debug))

            def replay(path):
                result = subprocess.run([host, boot, path], capture_output=True, timeout=35)
                (path / "trace.log").write_bytes(result.stdout)
                (path / "error.log").write_bytes(result.stderr)
                if result.returncode or result.stderr:
                    raise ValueError(f"{profile} {path.name}: {result.stderr!r}")
                return result.stdout

            baseline = replay(original_dir)
            compare_observations(baseline, replay(rebuilt_dir))
            profiles[profile] = {
                "original_bytecode_sha256": digest(native.read_bytes()),
                "rebuilt_bytecode_sha256": digest(rebuilt.read_bytes()),
                "trace_sha256": digest(baseline),
                "observations": len(PRIMITIVES),
            }
    return {
        "scope": "optional native React Luau signal replay; does not affect scored corpus",
        "revision": REVISION,
        "source_sha256": SOURCE_SHA256,
        "engine_base_commit": head,
        "report_sha256": digest(raw_report),
        "compiler_sha256": state["compiler_sha256"],
        "host_sha256": digest(host.read_bytes()),
        "bootstrap_sha256": digest(bootstrap.read_bytes()),
        "profiles": profiles,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("engine", "source", "compiler", "host", "results", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(execute(
        args.engine.resolve(), args.source.resolve(), args.compiler.resolve(), args.host.resolve(),
        args.results.resolve(), args.output.resolve(),
    ), indent=2))


if __name__ == "__main__":
    main()
