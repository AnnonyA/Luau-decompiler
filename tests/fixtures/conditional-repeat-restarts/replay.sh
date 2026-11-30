#!/usr/bin/env bash
# Replay both engines on the sealed Rosetta bytes. Pass absolute CLI paths.
set -eu
base_cli=${1:?pass the base dist/cli.js and the candidate dist/cli.js}
candidate_cli=${2:?pass the candidate dist/cli.js}
rosetta=${ROSETTA:-rosetta}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$(dirname "$0")"
sha256sum -c SHA256SUMS
(cd observations && sha256sum -c SHA256SUMS)

for bytes in *.luauc variants/*.luauc observations/*.luauc; do
    traces=.
    if [[ "$bytes" == observations/* ]]; then traces=observations; fi
    name=${bytes##*/}
    profile=${name%%+*}
    "$rosetta" run "$bytes" > "$work/original.trace"
    cmp "$traces/expected.trace" "$work/original.trace"
    for phase in before after; do
        cli=$candidate_cli
        expected="$work/original.trace"
        if [[ "$phase" == before ]]; then
            cli=$base_cli
            expected="$traces/$profile+x5.before.trace"
        fi
        node "$cli" decompile "$bytes" > "$work/recovered.luau"
        "$rosetta" compile "$work/recovered.luau" --profile "$profile" -o "$work/recovered.luauc"
        "$rosetta" run "$work/recovered.luauc" > "$work/recovered.trace"
        cmp "$expected" "$work/recovered.trace"
    done
    echo "$bytes passed"
done
