#!/bin/bash
# Copyright (C) 2026 Mark Ambrus
# SPDX-License-Identifier: GPL-3.0-only
#
# Compiles what the tests need. Then run: pnpm test
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
FLAGS="-O -parse-as-library -Xclang-linker -mexec-model=reactor -Xlinker --strip-all -Xlinker --gc-sections" \
  bash core.sh build/film.wasm ../Sources/Core.swift ../Sources/Edges.swift core/Serial.swift ../tests/Scene.swift tests/Film.swift &
film=$!
bash core.sh build/tests.wasm ../Sources/Core.swift ../Sources/Edges.swift core/Serial.swift ../tests/Scene.swift ../tests/main.swift
wait "$film"
