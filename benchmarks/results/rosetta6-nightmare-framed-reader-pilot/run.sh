#!/bin/bash
set -eu
o="$(cd "$(dirname "$0")" && pwd)"
r="$(cd "$o/../.." && pwd)"
exec 9>"$r/replay.lock"
flock -x 9
cd "$r/ros6"
for profile in O1g2+x6+o3 O2g1+x7+o3; do
  d="$o/$profile"
  for side in candidate; do
    [[ "$side" = official ]] && engine=official-b7f2c4f || engine=large-framed-reader-pilot
    p="$d/$side"; mkdir -p "$p"
    rc=0
    RAYON_NUM_THREADS=1 STOCK_ADAPTER="$r/ros6/adapters/annonya.sh" ANNONYA_DIR="$r/$engine" CAPTURE_DIR="$p" \
      ./target/release/rosetta check cases/deep_branches.luau --profiles "$profile" \
      --decompiler "luvex=$r/capture-stock.sh {}" --work "$p/details" --report "$p/verdict.json" > "$p/run.log" 2>&1 || rc=$?
    echo "$rc" > "$p/exit"
  done
  if [ "$(find "$r/evidence/reader-0810/$profile/candidate" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     [ "$(find "$d/candidate" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     cmp "$r/evidence/reader-0810/$profile/candidate"/input-* "$d"/candidate/input-*; then
    sha256sum "$d"/candidate/input-* | sed "s|$o/||" > "$d/input.sha256"
  fi
  echo "$profile"; jq -c '[.totals,.failures]' "$d"/candidate/verdict.json
done
