#!/usr/bin/env python3
"""Compare two complete corpus reports on identical bytecode, not averages from changing rosters."""
import argparse
import json
import math
from pathlib import Path


def keyed(rows, fields):
    result = {}
    for row in rows:
        key = tuple(row[name] for name in fields)
        if key in result:
            raise ValueError(f"duplicate report entry: {key}")
        result[key] = row
    return result


def compare(before, after):
    for witness in ("schema", "compiler_commit", "compiler_sha256", "harness_sha256", "upstream"):
        if before[witness] != after[witness]:
            raise ValueError(f"different {witness}; benchmark reports are not comparable")
    if before.get("runtime_dependencies", []) != after.get("runtime_dependencies", []):
        raise ValueError("different runtime-only dependency inputs")
    fields = ("project", "file", "profile")
    old, new = (keyed(report["rows"], fields) for report in (before, after))
    if not old or old.keys() != new.keys():
        raise ValueError("different or empty file/profile inventories")
    improvements, losses = [], []
    for key, a in old.items():
        b = new[key]
        for witness in ("source_sha256", "bytecode_sha256"):
            if not a.get(witness) or a.get(witness) != b.get(witness):
                raise ValueError(f"different or missing {witness}: {key}")
        if a["status"] != "roundtrip" or b["status"] != "roundtrip":
            raise ValueError(f"incomplete round trip: {key}")
        x, y = a["source_similarity"], b["source_similarity"]
        if not (0 <= x <= 100 and 0 <= y <= 100):
            raise ValueError(f"invalid similarity: {key}")
        delta = y - x
        if abs(delta) > 1e-10:
            row = dict(zip(fields, key)) | {"source_before": x, "source_after": y, "delta_pp": delta}
            (improvements if delta > 0 else losses).append(row)
    a, b = (keyed(report["scenarios"], ("scenario", "profile")) for report in (before, after))
    if not a or a.keys() != b.keys():
        raise ValueError("different or empty behavioral scenario inventories")
    for key, original in a.items():
        actual = b[key]
        if (original["trace_original_sha256"], original["loaded"]) != (actual["trace_original_sha256"], actual["loaded"]):
            raise ValueError(f"nondeterministic original trace or modular coverage: {key}")
    regressions = [list(key) for key, original in a.items()
                   if original["status"] == "match" and b[key]["status"] != "match"]
    avg = lambda rows: math.fsum(r["source_similarity"] for r in rows.values()) / len(rows)
    return {
        "files_times_profiles": len(old), "scenarios": len(a),
        "candidate_matching_scenarios": sum(r["status"] == "match" for r in b.values()),
        "source_before": avg(old), "source_after": avg(new), "delta_pp": avg(new) - avg(old),
        "improved": sorted(improvements, key=lambda r: -r["delta_pp"]),
        "worsened": sorted(losses, key=lambda r: r["delta_pp"]),
        "behavior_regressions": regressions,
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("before", type=Path)
    cli.add_argument("after", type=Path)
    cli.add_argument("--min-source", type=float)
    cli.add_argument("--no-loss", action="store_true", help="fail if any file/profile loses source similarity")
    args = cli.parse_args()
    try:
        data = compare(*(json.loads(p.read_text()) for p in (args.before, args.after)))
    except (ValueError, KeyError) as error:
        cli.exit(2, f"Cannot compare: {error}\n")
    print(json.dumps(data, indent=2))
    return int(bool(data["behavior_regressions"]
                    or data["candidate_matching_scenarios"] != data["scenarios"]
                    or (args.no_loss and data["worsened"])
                    or (args.min_source is not None and data["source_after"] < args.min_source)))


if __name__ == "__main__":
    raise SystemExit(main())
