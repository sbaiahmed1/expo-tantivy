#!/usr/bin/env bash
# Link the generated Swift bindings against a macOS build of the crate and run scripts/smoke/main.swift.
# Run scripts/build-ios.sh first (it generates the Swift bindings).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SWIFT="$ROOT/rust/target/expo-tantivy/swift"
WORK="$ROOT/rust/target/expo-tantivy/smoke"
[[ -f "$SWIFT/expo_tantivy.swift" ]] || { echo "Run scripts/build-ios.sh first" >&2; exit 1; }

cd "$ROOT/rust"
cargo build --locked --lib

rm -rf "$WORK"; mkdir -p "$WORK/include"
cp "$SWIFT/expo_tantivyFFI.h" "$WORK/include/"
cp "$SWIFT/expo_tantivyFFI.modulemap" "$WORK/include/module.modulemap"

xcrun swiftc -O \
  -I "$WORK/include" \
  "$SWIFT/expo_tantivy.swift" "$ROOT/scripts/smoke/main.swift" \
  "$ROOT/rust/target/debug/libexpo_tantivy.a" \
  -o "$WORK/smoke"
"$WORK/smoke"
