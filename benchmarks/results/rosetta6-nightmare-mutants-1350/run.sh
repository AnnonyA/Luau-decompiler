#!/bin/bash
set -eu
o="$(cd "$(dirname "$0")" && pwd)"
r="$(cd "$o/../.." && pwd)"
ledger="$r/evidence/nightmare-official-pass-timeouts-1330"
exec 9>"$r/replay.lock"
flock -x 9
cd "$r/ros6"
if [ ! -s "$o/sources.sha256" ] || [ ! -d "$o/sources" ]; then
  RAYON_NUM_THREADS=3 ./target/release/rosetta mutate --count 1000 --seed 1 --dump "$o/sources" > "$o/dump.log" 2>&1
  grep -F 'kept 1000 mutants' "$o/dump.log" | grep -F '(pool 1ae70a5a)'
  python "$ledger/verify-mutants.py" "$o/sources" > "$o/sources.sha256.tmp"
  mv "$o/sources.sha256.tmp" "$o/sources.sha256"
fi
jq -r '.rows[]|select(.section=="mutants")|[.case,.profile]|@tsv' "$ledger/index.json" > "$o/pairs.tsv"
while read -r name profile; do
  d="$o/$name--$profile"
  if [ -s "$d/input.sha256" ] && [ -s "$d/official/verdict.json" ] && [ -s "$d/candidate/verdict.json" ]; then continue; fi
  for side in official candidate; do
    [[ "$side" = official ]] && engine=official-b7f2c4f || engine=deep-branches-regressions
    p="$d/$side"
    mkdir -p "$p"
    rc=0
    RAYON_NUM_THREADS=1 STOCK_ADAPTER="$r/ros6/adapters/annonya.sh" ANNONYA_DIR="$r/$engine" CAPTURE_DIR="$p" \
      ./target/release/rosetta check "$o/sources/$name.luau" --profiles "$profile" \
      --decompiler "luvex=$r/capture-stock.sh {}" --work "$p/details" --report "$p/verdict.tmp.json" > "$p/run.log" 2>&1 || rc=$?
    echo "$rc" > "$p/exit"
    mv "$p/verdict.tmp.json" "$p/verdict.json"
  done
  if [ "$(find "$d/official" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     [ "$(find "$d/candidate" -maxdepth 1 -name 'input-*' | wc -l)" = 1 ] &&
     cmp "$d"/official/input-* "$d"/candidate/input-*; then
    sha256sum "$d"/{official,candidate}/input-* | sed "s|$o/||" > "$d/input.sha256"
  fi
  date -u; echo "$name $profile"; jq -c '[.totals,.failures]' "$d"/{official,candidate}/verdict.json
done < "$o/pairs.tsv"
