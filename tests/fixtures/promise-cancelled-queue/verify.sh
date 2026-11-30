#!/usr/bin/env bash
# Run with absolute paths to the pinned upstream checkout, its CLI and the built decompiler.
set -euo pipefail
export ROSETTA_ROOT=${1:?pass the Rosetta checkout}
rosetta=${2:?pass the Rosetta executable}
cli=${3:?pass dist/cli.js}
export PROMISE_FIXTURES
PROMISE_FIXTURES=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

test "$(git -C "$ROSETTA_ROOT" rev-parse HEAD)" = 5806735e41e6ecfe236991bc06bffabb35459dd7
(cd "$PROMISE_FIXTURES" && echo 'a1cac45c777b2787be01a7dcba04220b7d2b7853b1b64d9745c39d299200fa94  O0g1+x5.luauc' | sha256sum -c -)
node "$cli" decompile "$PROMISE_FIXTURES/O0g1+x5.luauc" > "$work/recovered.luau"
export RECOVERED_BYTECODE="$work/recovered.luauc"
"$rosetta" compile "$work/recovered.luau" --profile O0g1 -o "$RECOVERED_BYTECODE"

# The CLI's run command handles plain programs. Library bytecode and specs
# must share one VM, so call the stock library runner from an integration test.
mkdir -p "$work/tests"
cp "$ROSETTA_ROOT/Cargo.toml" "$ROSETTA_ROOT/Cargo.lock" "$work/"
ln -s "$ROSETTA_ROOT/src" "$work/src"
cp "$PROMISE_FIXTURES/replay.rs" "$work/tests/"
cargo test --locked --release --manifest-path "$work/Cargo.toml" --test replay replay_promise -- --nocapture
