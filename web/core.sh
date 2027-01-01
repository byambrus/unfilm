#!/bin/bash
# Copyright (C) 2026 Mark Ambrus
# SPDX-License-Identifier: GPL-3.0-only
#
# Compiles the tracking code to WebAssembly.
# Usage: bash web/core.sh <output.wasm> <swift files>...
#
# Needs Swift from swift.org and its WebAssembly SDK in the same version:
#   https://www.swift.org/documentation/articles/wasm-getting-started.html
# SWIFTC names another compiler, WASM_SDK the folder "wasm32-unknown-wasip1" of another SDK.
set -euo pipefail
out="$1"; shift
if [ -z "${WASM_SDK:-}" ]; then
  for dir in "$HOME/Library/org.swift.swiftpm/swift-sdks" "$HOME/.swiftpm/swift-sdks"; do
    [ -d "$dir" ] || continue
    found="$(find "$dir" -type d -name wasm32-unknown-wasip1 -path '*_wasm*' -maxdepth 4 | sort | tail -1)"
    if [ -n "$found" ]; then WASM_SDK="$found"; fi
  done
fi
if [ ! -d "${WASM_SDK:-}" ]; then
  echo "The Swift SDK for WebAssembly is missing. See the comment at the top of web/core.sh."
  exit 1
fi
lib="$WASM_SDK/swift.xctoolchain/usr/lib/swift_static"
"${SWIFTC:-swiftc}" -swift-version 5 -suppress-warnings ${FLAGS:--O} \
  -target wasm32-unknown-wasip1 -sdk "$WASM_SDK/WASI.sdk" -resource-dir "$lib" -static-stdlib -Xcc -msimd128 \
  -Xclang-linker -resource-dir -Xclang-linker "$lib/clang" -Xlinker -z -Xlinker stack-size=1048576 \
  "$@" -o "$out"
