#!/bin/bash
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"; r="$(cd "$d/../.." && pwd)"
exec 9>"$r/replay.lock"; flock -x 9
while read -r name profile; do
 o="$d/$name"
 mkdir -p "$o"/{official,candidate}
 for side in official candidate; do
  [[ "$side" = official ]] && engine=official-b7f2c4f || engine=gauntlet-lazy-tables
  p="$o/$side"
  (
   cd "$r/ros6"
   rc=0
   RAYON_NUM_THREADS=1 STOCK_ADAPTER="$r/ros6/adapters/annonya.sh" ANNONYA_DIR="$r/$engine" CAPTURE_DIR="$p" \
    ./target/release/rosetta check "cases/$name.luau" --profiles "$profile" --decompiler "luvex=$r/capture-stock.sh {}" --work "$p/details" --report "$p/verdict.json" >"$p/run.log" 2>&1 || rc=$?
   echo "$rc" >"$p/exit"
  )
 done
 set -- "$o"/official/input-*; [[ $# = 1 && -f "$1" ]]; a="$1"
 set -- "$o"/candidate/input-*; [[ $# = 1 && -f "$1" ]]; b="$1"
 cmp "$a" "$b"
 sha256sum "$a" "$b" >"$o/input.sha256"
 printf '%s %s\n' "$name" "$profile"
 for side in official candidate; do jq -c '[.totals,.failures]' "$o/$side/verdict.json"; done
done <<'EOF'
builtins O1g2+x6+o3
error_paths O0g2+x6+o2
evaluation_order O0g2+x6+o2
nested_inlining O2g1+x7+o3
register_pressure O1g2+x6+o3
upvalue_identity O0g2+x6+o2
EOF
