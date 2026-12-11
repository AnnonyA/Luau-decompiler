#!/bin/sh
set -eu
p="$(mktemp "$CAPTURE_DIR/input-XXXXXXXX")"
cp -- "$1" "$p"
exec "$STOCK_ADAPTER" "$@"
