#!/bin/bash
set -eu
o="$(cd "$(dirname "$0")" && pwd)"
r="$(cd "$o/../.." && pwd)"
exec 9>"$r/replay.lock"
flock -x 9
while read -r seed profile; do
  d="$o/$seed--$profile"
  for side in candidate; do
    [[ "$side" = official ]] && engine=official-b7f2c4f || engine=large-framed-reader-budget
    p="$d/$side"
    mkdir -p "$p"
    (
      cd "$r/ros6"
      rc=0
      RAYON_NUM_THREADS=1 STOCK_ADAPTER="$r/ros6/adapters/annonya.sh" ANNONYA_DIR="$r/$engine" CAPTURE_DIR="$p" \
        ./target/release/rosetta fuzz --grammar nasty --seeds "$seed..$((seed+1))" --profiles "$profile" \
        --decompiler "luvex=$r/capture-stock.sh {}" --work "$p/details" --report "$p/verdict.json" > "$p/run.log" 2>&1 || rc=$?
      echo "$rc" > "$p/exit"
    )
  done
  date -u
  echo "$d"
  jq -c '.totals' "$d"/candidate/verdict.json
done < "$o/pairs.tsv"
