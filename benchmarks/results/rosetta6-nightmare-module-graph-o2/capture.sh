#!/bin/sh
set -eu
p="$(mktemp "$CAPTURE_DIR/input-XXXXXXXX")"
cp -- "$1" "$p"
printf '%s\n' "${p##*/}" >> "$CAPTURE_DIR/input-order.txt"
exec "$STOCK_ADAPTER" "$@"
