#!/bin/bash
set -eu
o="$(cd "$(dirname "$0")" && pwd)"
r="$(cd "$o/../.." && pwd)"
exec 9>"$r/replay.lock"
flock -x 9
cd "$r/ros6"
for side in official candidate; do
  [[ "$side" = official ]] && eng=official-b7f2c4f || eng=deep-branches-regressions
  p="$o/$side"; mkdir "$p"
  rc=0
  RAYON_NUM_THREADS=1 STOCK_ADAPTER="$r/ros6/adapters/annonya.sh" ANNONYA_DIR="$r/$eng" CAPTURE_DIR="$p" \
    ./target/release/rosetta check cases/module_graph.luau --profiles O2g1+x7+o3 \
    --decompiler "luvex=$o/capture.sh {}" --work "$p/details" --report "$p/verdict.json" > "$p/run.log" 2>&1 || rc=$?
  echo "$rc" > "$p/exit"
  jq -c '[.totals,.failures,.seconds]' "$p/verdict.json"
done
