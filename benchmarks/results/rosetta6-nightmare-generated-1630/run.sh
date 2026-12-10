#!/bin/bash
set -eu
o="$(cd "$(dirname "$0")" && pwd)"
r="$(cd "$o/../.." && pwd)"
exec 9>"$r/replay.lock"
flock -x 9
while read -r seed profile; do
  d="$o/$seed--$profile"
  for side in official candidate; do
    [[ "$side" = official ]] && engine=official-b7f2c4f || engine=deep-branches-regressions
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
  if [ "$(find "$d/official" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     [ "$(find "$d/candidate" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     cmp "$d"/official/input-* "$d"/candidate/input-*; then
    sha256sum "$d"/{official,candidate}/input-* | sed "s|$o/||" > "$d/input.sha256"
  fi
  date -u
  echo "$d"
  jq -c '.totals' "$d"/{official,candidate}/verdict.json
done <<'PLAN'
1527 O2g1+x7+o3
1557 O1g2+x6+o3
1557 O2g1+x7+o3
1589 O0g1+x7+o1
1589 O1g2+x6+o3
1589 O2g1+x7+o3
PLAN
