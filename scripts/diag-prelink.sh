#!/usr/bin/env bash
# TEMPORARY: diagnoses why the merged iOS library fails to link on Xcode 26 (undefined
# _rust_eh_personality). Run after scripts/build-ios.sh. Remove before merging.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$ROOT/rust/target/expo-tantivy"
OUT="$STAGE/diag"
DT="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}"
OBJCOPY="$(rustc --print sysroot)/lib/rustlib/$(rustc -vV | sed -n 's/^host: //p')/bin/llvm-objcopy"
rm -rf "$OUT"
mkdir -p "$OUT"
xcrun ld -v 2>&1 | head -1

personality() { xcrun nm -m "$1" 2>/dev/null | grep rust_eh_personality || echo "    (none)"; }

# <name> <ld flags> <strip flags or "none"> <extra exported symbol or "none">
variant() {
  local slice=$1 platform=$2 target=$3 sdk=$4 name=$5 ldflags=$6 stripflags=$7 extra=$8
  local d="$OUT/$slice-$name"
  mkdir -p "$d"
  cp "$ROOT/rust/target/$( [ "$slice" = device ] && echo aarch64-apple-ios || echo aarch64-apple-ios-sim )/release/libexpo_tantivy.a" "$d/raw.a"
  "$OBJCOPY" --remove-section=__LLVM,__bitcode --remove-section=__LLVM,__cmdline "$d/raw.a"
  cp "$STAGE/ios/exported-symbols.txt" "$d/exports.txt"
  [ "$extra" != none ] && echo "$extra" >> "$d/exports.txt"
  echo "== $slice / $name: ld -r $ldflags, strip $stripflags, extra export $extra"
  echo "  raw archive after objcopy:"; personality "$d/raw.a" | sort -u | head -3
  # shellcheck disable=SC2086
  xcrun ld -r $ldflags -arch arm64 -platform_version "$platform" "$DT" "$DT" \
    -force_load "$d/raw.a" -exported_symbols_list "$d/exports.txt" -o "$d/m.o"
  echo "  after ld -r:"; personality "$d/m.o"
  # shellcheck disable=SC2086
  [ "$stripflags" != none ] && xcrun strip $stripflags "$d/m.o"
  echo "  after strip:"; personality "$d/m.o"
  xcrun libtool -static -o "$d/lib.a" "$d/m.o"
  if xcrun -sdk "$sdk" clang -target "$target" -dynamiclib -Wl,-force_load,"$d/lib.a" -o "$d/t.dylib" 2> "$d/link.log"; then
    echo "  RESULT: links, archive $(du -m "$d/lib.a" | cut -f1) MiB"
  else
    echo "  RESULT: FAILS"; grep -A2 Undefined "$d/link.log" | head -3
  fi
}

for slice in device sim; do
  if [ $slice = device ]; then p=ios; t="arm64-apple-ios$DT"; s=iphoneos
  else p=ios-simulator; t="arm64-apple-ios$DT-simulator"; s=iphonesimulator; fi
  variant $slice $p "$t" $s current   "-S"    "-S -x" none
  variant $slice $p "$t" $s nostripx  "-S"    "-S"    none
  variant $slice $p "$t" $s ld-x      "-S -x" none    none
  variant $slice $p "$t" $s export    "-S"    "-S -x" _rust_eh_personality
done
exit 0
