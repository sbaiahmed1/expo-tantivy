#!/usr/bin/env bash
# Build the iOS XCFramework and the Swift bindings.
# Output (where the package ships them from): ios/ExpoTantivyFFI.xcframework, ios/generated/expo_tantivy.swift.
# Scratch files go to rust/target/expo-tantivy/.
# Needs: macOS with Xcode, rustup with the aarch64-apple-ios, aarch64-apple-ios-sim and x86_64-apple-ios targets.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CRATE="$ROOT/rust"
STAGE="$CRATE/target/expo-tantivy"
LIB=libexpo_tantivy.a

# Expo SDK 58's minimum iOS version. rustc reads this for every Apple target.
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}"

cd "$CRATE"

echo "==> Release static libraries (iOS $IPHONEOS_DEPLOYMENT_TARGET)"
for t in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
  cargo build --locked --release --lib --target "$t"
done

echo "==> Swift bindings (from an unstripped host debug build; release strips UniFFI metadata)"
cargo build --locked --lib
rm -rf "$STAGE/swift"
cargo run --locked --quiet --features cli --bin uniffi-bindgen -- \
  generate target/debug/libexpo_tantivy.dylib --language swift --out-dir "$STAGE/swift"
mkdir -p "$ROOT/ios/generated"
cp "$STAGE/swift/expo_tantivy.swift" "$ROOT/ios/generated/"

echo "==> XCFramework"
rm -rf "$STAGE/ios" "$ROOT/ios/ExpoTantivyFFI.xcframework"
mkdir -p "$STAGE/ios/device" "$STAGE/ios/sim" "$STAGE/ios/headers/expo_tantivyFFI"
cp "target/aarch64-apple-ios/release/$LIB" "$STAGE/ios/device/$LIB"
lipo -create \
  "target/aarch64-apple-ios-sim/release/$LIB" \
  "target/x86_64-apple-ios/release/$LIB" \
  -output "$STAGE/ios/sim/$LIB"
# Cargo's strip setting covers linked outputs only. Static libraries keep libstd's and every
# crate's debug info (about 75% of the file), which would bloat the npm package. Debug info and
# local symbols aren't needed to link.
xcrun strip -S -x "$STAGE/ios/device/$LIB" "$STAGE/ios/sim/$LIB"
# Headers go in a subfolder named after the module: every XCFramework's Headers/ is merged
# into one include path, so a bare module.modulemap would clash with other frameworks.
cp "$STAGE/swift/expo_tantivyFFI.h" "$STAGE/ios/headers/expo_tantivyFFI/"
cp "$STAGE/swift/expo_tantivyFFI.modulemap" "$STAGE/ios/headers/expo_tantivyFFI/module.modulemap"
xcodebuild -create-xcframework \
  -library "$STAGE/ios/device/$LIB" -headers "$STAGE/ios/headers" \
  -library "$STAGE/ios/sim/$LIB" -headers "$STAGE/ios/headers" \
  -output "$ROOT/ios/ExpoTantivyFFI.xcframework" >/dev/null

echo "==> Swift bindings typecheck against the device slice"
SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
xcrun swiftc -typecheck \
  -sdk "$SDK" -target "arm64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET" \
  -I "$STAGE/ios/headers/expo_tantivyFFI" \
  "$ROOT/ios/generated/expo_tantivy.swift"
echo "    ok"

echo "==> Sizes"
human() { awk -v b="$1" 'BEGIN { printf "%.2f MiB", b / 1048576 }'; }
DYLIB="target/aarch64-apple-ios/release/libexpo_tantivy.dylib"
printf "  device .a, stripped (not app cost)     %s\n" "$(human "$(stat -f %z "$STAGE/ios/device/$LIB")")"
printf "  simulator .a, stripped (two archs)     %s\n" "$(human "$(stat -f %z "$STAGE/ios/sim/$LIB")")"
printf "  XCFramework                            %s\n" "$(du -sh "$ROOT/ios/ExpoTantivyFFI.xcframework" | cut -f1)"
printf "  device dylib (linked-size proxy)       %s, gzip %s\n" \
  "$(human "$(stat -f %z "$DYLIB")")" "$(human "$(gzip -9c "$DYLIB" | wc -c)")"
echo "  A .a holds libstd and every dependency's objects. The app links only what is reachable,"
echo "  which the dylib approximates. Confirm in a real linked app."

# What fills the stripped device archive, to explain a size that differs between machines: the
# rest of the file, beyond these sections, is symbol and string tables.
echo "  $(rustc -V), $(xcodebuild -version | head -1), iOS SDK $(xcrun --sdk iphoneos --show-sdk-version)"
xcrun size "$STAGE/ios/device/$LIB" | awk -v file="$(stat -f %z "$STAGE/ios/device/$LIB")" '
  NR > 1 { code += $1; data += $2; other += $4; members++ }
  END {
    printf "  device .a: %d objects; code %.1f MiB, data %.1f MiB, other sections %.1f MiB, tables %.1f MiB\n",
      members, code / 1048576, data / 1048576, other / 1048576, (file - code - data - other) / 1048576
  }'
