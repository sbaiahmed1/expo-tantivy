#!/usr/bin/env bash
# Build the iOS XCFramework and the Swift bindings.
# Output (where the package ships them from): ios/ExpoTantivyFFI.xcframework, ios/generated/expo_tantivy.swift.
# Scratch files go to rust/target/expo-tantivy/.
# Needs: macOS with Xcode, rustup with the aarch64-apple-ios and aarch64-apple-ios-sim targets and
# the llvm-tools component (rustup component add llvm-tools).
# The simulator slice is Apple silicon only: Intel Macs can't run the iOS simulator with it.
set -euo pipefail

# Rust's own llvm-objcopy, from the llvm-tools component. It reads the LLVM bitcode that Rust
# writes, which Apple's tools may be too old to read.
OBJCOPY="$(rustc --print sysroot)/lib/rustlib/$(rustc -vV | sed -n 's/^host: //p')/bin/llvm-objcopy"
if [ ! -x "$OBJCOPY" ]; then
  echo "error: llvm-objcopy not found. Run: rustup component add llvm-tools" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CRATE="$ROOT/rust"
STAGE="$CRATE/target/expo-tantivy"
LIB=libexpo_tantivy.a

# Expo SDK 58's minimum iOS version. rustc reads this for every Apple target.
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}"

cd "$CRATE"

echo "==> Release static libraries (iOS $IPHONEOS_DEPLOYMENT_TARGET)"
for t in aarch64-apple-ios aarch64-apple-ios-sim; do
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
cp "target/aarch64-apple-ios-sim/release/$LIB" "$STAGE/ios/sim/$LIB"
# Cargo's strip setting covers linked outputs only, so each archive still holds every crate's
# object files with their debug info and the names of every internal Rust function. Merge each
# archive into one object that exports only the functions the Swift bindings call (the ones in
# the UniFFI header), then strip the rest. This halves the archive, and keeps Rust's standard
# library symbols from clashing with another Rust library in the same app.
grep -oE '\b(uniffi|ffi)_expo_tantivy_[A-Za-z0-9_]+' "$STAGE/swift/expo_tantivyFFI.h" | sort -u \
  | sed 's/^/_/' > "$STAGE/ios/exported-symbols.txt"
prelink() { # <dir> <ld platform> <clang target> <sdk>
  # Rust's standard library and dependencies embed LLVM bitcode (__LLVM,__bitcode) for
  # cross-crate optimization. Xcode 27's tools drop it; Xcode 26's keep about 69 MiB of it, and
  # its nm can't read bitcode from Rust's newer LLVM. Remove it before Apple's tools see it.
  "$OBJCOPY" --remove-section=__LLVM,__bitcode --remove-section=__LLVM,__cmdline "$1/$LIB"
  # The linker drops the debug info (-S) and the local symbols (-x) itself. Don't run strip on the
  # result: Xcode 26's strip turns the unwind info's reference to _rust_eh_personality into an
  # undefined symbol, and the app fails to link.
  xcrun ld -r -S -x -arch arm64 -platform_version "$2" "$IPHONEOS_DEPLOYMENT_TARGET" "$IPHONEOS_DEPLOYMENT_TARGET" \
    -force_load "$1/$LIB" -exported_symbols_list "$STAGE/ios/exported-symbols.txt" -o "$1/expo_tantivy.o"
  if xcrun otool -l "$1/expo_tantivy.o" | grep -q 'segname __LLVM'; then
    echo "error: LLVM bitcode is still in $1/expo_tantivy.o" >&2
    exit 1
  fi
  rm "$1/$LIB"
  xcrun libtool -static -o "$1/$LIB" "$1/expo_tantivy.o"
  rm "$1/expo_tantivy.o"
  local wanted exported
  wanted=$(wc -l < "$STAGE/ios/exported-symbols.txt")
  exported=$(xcrun nm -gU "$1/$LIB" | grep -cE ' _(uniffi|ffi)_expo_tantivy_' || true)
  if [ "$exported" -ne "$wanted" ]; then
    echo "error: $1/$LIB exports $exported of the $wanted functions in the header" >&2
    exit 1
  fi
  link_check "$1/$LIB" "$3" "$4"
}
# Links the finished library into a throwaway dynamic library, the way an app links it. The
# merge can produce an archive that looks right and still fails to link, depending on the
# Xcode version, so the build fails here instead of in the app.
link_check() { # <archive> <clang target> <sdk>
  local leaked
  leaked=$(xcrun nm -u "$1" | grep -E '^(_rust_|__ZN|__R)' || true)
  if [ -n "$leaked" ]; then
    echo "error: $1 needs Rust symbols it should define itself:" >&2
    echo "$leaked" >&2
    exit 1
  fi
  if ! xcrun -sdk "$3" clang -target "$2" -dynamiclib -Wl,-force_load,"$1" \
    -o "$STAGE/ios/link-check.dylib"; then
    echo "error: $1 doesn't link" >&2
    exit 1
  fi
  rm "$STAGE/ios/link-check.dylib"
}
prelink "$STAGE/ios/device" ios "arm64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET" iphoneos
prelink "$STAGE/ios/sim" ios-simulator "arm64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET-simulator" iphonesimulator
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
printf "  simulator .a, stripped                 %s\n" "$(human "$(stat -f %z "$STAGE/ios/sim/$LIB")")"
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
