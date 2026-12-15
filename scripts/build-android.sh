#!/usr/bin/env bash
# Build the Android .so files (16 KB page aligned) and the Kotlin bindings.
# Output (where the package ships them from): android/src/main/jniLibs/<abi>/libexpo_tantivy.so,
# android/src/main/java/uniffi/expo_tantivy/expo_tantivy.kt.
# Needs: rustup with the Android targets, cargo-ndk, and an NDK (ANDROID_NDK_HOME, or the newest
# one under $ANDROID_HOME/ndk). Runs on macOS and Linux.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CRATE="$ROOT/rust"
JNI="$ROOT/android/src/main/jniLibs"
KT="$ROOT/android/src/main/java"
ABIS=(${ABIS:-arm64-v8a armeabi-v7a x86_64})
API="${ANDROID_API:-24}"   # Android 7, Expo SDK 58's minimum

if [[ -z "${ANDROID_NDK_HOME:-}" ]]; then
  SDK_DIR="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  ANDROID_NDK_HOME="$(ls -d "$SDK_DIR"/ndk/*/ 2>/dev/null | sort -V | tail -1)"
  ANDROID_NDK_HOME="${ANDROID_NDK_HOME%/}"
fi
[[ -d "$ANDROID_NDK_HOME" ]] || { echo "No NDK found; set ANDROID_NDK_HOME" >&2; exit 1; }
export ANDROID_NDK_HOME
READELF="$(ls "$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-readelf | head -1)"
echo "==> NDK $(basename "$ANDROID_NDK_HOME"), API $API, ABIs ${ABIS[*]}"

# 16 KB pages: set it ourselves instead of trusting an NDK default. Per target, so host build
# scripts (linked by Apple's ld) never see the flag.
PAGE="-C link-arg=-Wl,-z,max-page-size=16384"
for triple in AARCH64_LINUX_ANDROID ARMV7_LINUX_ANDROIDEABI X86_64_LINUX_ANDROID I686_LINUX_ANDROID; do
  export "CARGO_TARGET_${triple}_RUSTFLAGS=$PAGE"
done

# The bindings are generated from a host build, whose library name depends on the host OS.
case "$(uname -s)" in
  Darwin) HOST_LIB=libexpo_tantivy.dylib ;;
  *) HOST_LIB=libexpo_tantivy.so ;;
esac
size() { wc -c <"$1" | tr -d ' '; }

cd "$CRATE"

echo "==> Release shared libraries"
rm -rf "$JNI"
targs=(); for a in "${ABIS[@]}"; do targs+=(-t "$a"); done
cargo ndk "${targs[@]}" -P "$API" -o "$JNI" build --locked --release --lib

echo "==> Kotlin bindings (from an unstripped host debug build)"
cargo build --locked --lib
rm -rf "$KT/uniffi"
cargo run --locked --quiet --features cli --bin uniffi-bindgen -- \
  generate "target/debug/$HOST_LIB" --language kotlin --no-format --out-dir "$KT"

echo "==> 16 KB alignment and sizes"
human() { awk -v b="$1" 'BEGIN { printf "%.2f MiB", b / 1048576 }'; }
fail=0
for a in "${ABIS[@]}"; do
  so="$JNI/$a/libexpo_tantivy.so"
  aligns="$("$READELF" -lW "$so" | awk '$1 == "LOAD" { print $NF }' | sort -u | tr '\n' ' ')"
  ok=yes; for al in $aligns; do (( al >= 0x4000 )) || ok=no; done
  [[ $ok == yes ]] || fail=1
  printf "  %-12s %s  gzip %s  LOAD align %s-> %s\n" "$a" \
    "$(human "$(size "$so")")" "$(human "$(gzip -9c "$so" | wc -c)")" "$aligns" "$ok"
done
exit $fail
