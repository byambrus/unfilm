#!/bin/bash
# Copyright (C) 2026 Mark Ambrus
# SPDX-License-Identifier: GPL-3.0-only
#
# Compiles the tracking code for the web version to web/build/core.wasm. Run it before "pnpm dev" or "pnpm build".
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
FLAGS="-O -parse-as-library -Xclang-linker -mexec-model=reactor -Xlinker --strip-all -Xlinker --gc-sections" \
  bash core.sh build/core.wasm ../Sources/Core.swift ../Sources/Edges.swift core/*.swift
echo "Done: $(pwd)/build/core.wasm"
